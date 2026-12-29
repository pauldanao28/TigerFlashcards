import { supabase, createScopedReadClient } from "@/lib/supabase";
import { scopedReadToken } from "@/lib/cardsCriticalRead";
import { rememberStudyGoalIds, studyGoalDay } from "@/lib/dailyStudyGoal";
import { countSourceChanged } from "@/lib/routineCountClient";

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
  const persisted=save(userId, [...queue, event]);if(persisted)countSourceChanged(userId);return persisted;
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
    const events=readReviewQueue(userId);
    if(!events.length)return {flushed:0,remaining:0};
    let flushed = 0;
    let revoked=false;
    let controller:AbortController|null=null;
    // A flight belongs to its original account even if that account signs
    // back in before a delayed response. Revoke on any observed change.
    const {data:{subscription}}=supabase.auth.onAuthStateChange((kind,session)=>{
      if(kind==="SIGNED_OUT"||kind==="PASSWORD_RECOVERY"||session?.user.id!==userId){
        revoked=true;controller?.abort();
      }
    });
    const verifiedToken=async()=>{
      if(revoked)throw Error("Review sync account changed");
      const {data,error}=await timeout(supabase.auth.getSession(),6000);
      if(revoked||error)throw Error("Review sync session unavailable");
      return scopedReadToken(data.session,userId);
    };
    try {
      for (const event of events) {
        // Another tab can already acknowledge this exact immutable event.
        if(!readReviewQueue(userId).some(item=>item.id===event.id))continue;
        try {
          const originalToken=await verifiedToken();
          controller=new AbortController();
          const signal=controller.signal;
          // Capture the verified original owner's JWT; the global client may
          // acquire a different JWT between queuing an RPC and sending it.
          const client=createScopedReadClient(async()=>{
            if(revoked||signal.aborted)throw Error("Review sync account changed");
            return originalToken;
          });
          const {error}=await timeout(client.rpc("record_study_review_queued", {
            p_card_id: event.cardId,
            p_direction: event.direction,
            p_passed: event.passed,
            p_event_id: event.id,
            p_reviewed_at: event.reviewedAt,
          }).abortSignal(signal),6000);
          if(error){
            console.error("Review event remains queued:", error.message);
            break;
          }
          // A successful but late response after account switch is not an
          // ACK for this local flight. Keep the UUID for idempotent A retry.
          await verifiedToken();
          if(revoked||signal.aborted)break;
          const current=readReviewQueue(userId);
          if(!current.some(item=>item.id===event.id))continue;
          // Cache actual confirmed immutable ID before removing its outbox item.
          if(event.passed&&Number.isFinite(Date.parse(event.reviewedAt)))rememberStudyGoalIds(userId,studyGoalDay(Date.parse(event.reviewedAt)),[event.id]);
          if(!save(userId,current.filter(item=>item.id!==event.id)))break;
          flushed+=1;
        }catch(error){
          console.warn("Review sync deferred:",error instanceof Error?error.message:"Request failed");
          break;
        }finally{controller?.abort();controller=null;}
      }
    }finally{subscription.unsubscribe();}
    // Do not reconcile after EVERY graded card. Reconciliation takes a profile
    // row lock and can delay the ten-Pass award behind a queue of RPCs.
    // The goal-award path and manual Home sync explicitly reconcile after upload.
    if(flushed)countSourceChanged(userId);
    return { flushed, remaining: readReviewQueue(userId).length };
  })();
  running.set(userId, task);
  const clear = () => { if (running.get(userId) === task) running.delete(userId); };
  void task.then(clear, clear);
  return task;
}
