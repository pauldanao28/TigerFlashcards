import { supabase } from "@/lib/supabase";

// Each grade is an immutable event, unlike user_scores, where later grades
// supersede earlier card totals. Persist BEFORE sending so a PWA close cannot
// silently lose the grade's review history.
export interface QueuedReview {
  id: string;
  cardId: string;
  direction: "jp_to_en" | "en_to_jp";
  passed: boolean;
  reviewedAt: string;
}

const key = (userId: string) => `flashkado_review_event_queue_${userId}`;
const running = new Map<string, Promise<{ flushed: number; remaining: number }>>();

function newUuid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  // Fallback for older browser WebViews that lack randomUUID.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const n = Math.floor(Math.random() * 16);
    return (c === "x" ? n : (n & 3) | 8).toString(16);
  });
}

export function readReviewQueue(userId: string): QueuedReview[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key(userId)) ?? "[]");
    return Array.isArray(parsed) ? parsed as QueuedReview[] : [];
  } catch { return []; }
}

function save(userId: string, queue: QueuedReview[]): boolean {
  try { localStorage.setItem(key(userId), JSON.stringify(queue)); return true; }
  catch (e) { console.error("Cannot persist review queue:", e); return false; }
}

export function enqueueReview(
  userId: string, cardId: string,
  direction: QueuedReview["direction"], passed: boolean,
): boolean {
  const queue = readReviewQueue(userId);
  const event: QueuedReview = {
    id: newUuid(), cardId, direction, passed, reviewedAt: new Date().toISOString(),
  };
  return save(userId, [...queue, event]);
}

function timeout<T>(input: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Review sync timed out")), ms);
    Promise.resolve(input).then(
      result => { clearTimeout(timer); resolve(result); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

export function flushReviewQueue(userId: string): Promise<{ flushed: number; remaining: number }> {
  const inFlight = running.get(userId);
  if (inFlight) return inFlight;
  const task = (async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return { flushed: 0, remaining: readReviewQueue(userId).length };
    }
    let flushed = 0;
    for (const event of readReviewQueue(userId)) {
      try {
        const { error } = await timeout(supabase.rpc("record_study_review_queued", {
          p_card_id: event.cardId,
          p_direction: event.direction,
          p_passed: event.passed,
          p_event_id: event.id,
          p_reviewed_at: event.reviewedAt,
        }), 6000);
        if (error) {
          console.error("Review event remains queued:", error.message);
          // If the new SQL migration hasn't been applied, don't discard data.
          break;
        }
        const current = readReviewQueue(userId);
        // Remove only the acknowledged event, preserving grades added mid-sync.
        if (!save(userId, current.filter(item => item.id !== event.id))) break;
        flushed += 1;
      } catch (error) {
        console.warn("Review sync deferred:", error);
        break;
      }
    }
    if (flushed > 0) {
      // Sync may include yesterday's offline grades; rebuild consecutive history
      // using their original timestamps, without awarding an unqualified day.
      try {
        const { error } = await supabase.rpc("reconcile_study_streak");
        if (error) console.warn("Streak reconciliation deferred:", error.message);
      } catch (error) {
        console.warn("Streak reconciliation will retry on next sync:", error);
      }
    }
    return { flushed, remaining: readReviewQueue(userId).length };
  })();
  running.set(userId, task);
  const clear = () => { if (running.get(userId) === task) running.delete(userId); };
  void task.then(clear, clear);
  return task;
}
