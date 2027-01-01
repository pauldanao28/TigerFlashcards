// Daily count and immutable event history are separate writes. This ratio is
// based on confirmed review events only. Count parity is a necessary sanity
// gate, not proof that every original attempt is represented.
const MAX_ACCURACY_REVIEWS = 1000;
export function canReadTodayAccuracy(reviewed: number, dashboardDay: string, serverDay: string, current: boolean): boolean {
  return current && dashboardDay === serverDay && Number.isInteger(reviewed) && reviewed > 0 && reviewed <= MAX_ACCURACY_REVIEWS;
}
export function verifiedTodayAccuracy(reviewed: number, result: {data: unknown; count: number | null; error: unknown}): number | null {
  if (!Number.isInteger(reviewed) || reviewed <= 0 || reviewed > MAX_ACCURACY_REVIEWS || result.error || result.count !== reviewed || !Array.isArray(result.data) || result.data.length !== reviewed) return null;
  let passes = 0;
  for (const row of result.data) {
    if (!row || typeof row.passed !== "boolean") return null;
    if (row.passed) passes++;
  }
  return Math.round(100 * passes / reviewed);
}

// The existing queue reader deliberately treats broken storage as empty for
// recovery callers. Accuracy must distinguish unknown storage from a real
// empty outbox; never write or remove any queue item in this read-only helper.
export function todayAccuracyQueueState(account: string, read: (key: string) => string | null = key => localStorage.getItem(key)): "empty" | "pending" | "unknown" {
  if (!account) return "unknown";
  try {
    const raw = read("flashkado_review_event_queue_" + account);
    if (raw === null) return "empty";
    const queue: unknown = JSON.parse(raw);
    return Array.isArray(queue) ? queue.length ? "pending" : "empty" : "unknown";
  } catch { return "unknown"; }
}
// A failed enqueue is already surfaced by Study's existing unsaved-review
// alert. Remember that uncertainty for this browser session and account-day
// only. There is no durable proof for historical, cross-device or reloaded
// failures; do not invent a confirmed original-attempt cohort or new storage.
const failedReviewDays = new Map<string, string>();
export function noteTodayReviewPersistenceFailure(account: string, day: string): void {
  if (account && day) failedReviewDays.set(account, day);
}
export function hasTodayReviewPersistenceFailure(account: string, day: string): boolean {
  return failedReviewDays.get(account) === day;
}
