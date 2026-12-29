import { supabase } from "@/lib/supabase";
import { createStudyScoreWriteSequencer } from "@/lib/studyScoreFence";

// A pass/fail answer's own user_scores row is the one piece of study data that must
// never be lost offline — it's the entire point of studying, and it's the input the
// "next card" picker weights against. Everything else a graded answer touches in
// StudyView (streaks, badges, daily review/mastery counts, friend notifications) is
// forward-only gamification tied to "today" in a specific timezone — replaying those
// correctly after an unknown-length offline gap (a flight, say) risks double-counting
// or misfiring a streak, so they're deliberately left exactly as they already were:
// fire-and-forget, silently no-op while offline, and simply resume working the next
// time a card is graded after reconnecting. This file only guarantees the scores
// themselves make it to the server eventually, not every side effect of earning them.
export interface QueuedScoreUpsert {
  id: string;
  payload: {
    user_id: string;
    card_id: string;
    scores_json: unknown;
    updated_at: string;
    reflex_time_total_ms?: number;
    reflex_attempts?: number;
  };
}

const queueKey = (userId: string) => `flashkado_offline_score_queue_${userId}`;

// crypto.randomUUID() isn't available on every browser this app runs on (missing
// before iOS 15.4's WebKit, for one) — a thrown ReferenceError here would propagate
// out of upsertScoreOrQueue uncaught, since it happens inside that function's own
// catch block, breaking the rest of handleScore's post-grade UI updates. Doesn't
// need to be a real UUID, just unique enough to identify one queue entry.
function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// A bare fetch() has no built-in timeout — on a degraded connection (an onboard
// wifi captive portal that never actively refuses the connection, just never
// responds) the real upsert below could hang far longer than a user will wait
// mid-review before this falls back to queuing it instead.
function withTimeout<T>(promise: PromiseLike<T>, ms: number,onTimeout:()=>void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {onTimeout();reject(new Error("offline queue: request timed out"));}, ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}
const REQUEST_TIMEOUT_MS = 6000;
const scoreWrites=createStudyScoreWriteSequencer();
const confirmed=new Map<string,QueuedScoreUpsert["payload"]>();
const scoreKey=(userId:string,cardId:string)=>JSON.stringify([userId,cardId]);
const isSuperseded=(older:QueuedScoreUpsert["payload"],newer:QueuedScoreUpsert["payload"])=>{
  const a=Date.parse(older.updated_at),b=Date.parse(newer.updated_at);
  return older.user_id===newer.user_id&&older.card_id===newer.card_id&&Number.isFinite(a)&&Number.isFinite(b)&&(a<b||
    (a===b&&JSON.stringify(older.scores_json)===JSON.stringify(newer.scores_json)));
};
const postScore=(payload:QueuedScoreUpsert["payload"])=>{
  const controller=new AbortController();
  return withTimeout(supabase.from("user_scores").upsert(payload,{onConflict:"user_id,card_id"}).abortSignal(controller.signal),REQUEST_TIMEOUT_MS,()=>controller.abort());
};

export function readScoreQueue(userId: string): QueuedScoreUpsert[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(queueKey(userId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeScoreQueue(userId: string, queue: QueuedScoreUpsert[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(queueKey(userId), JSON.stringify(queue));
  } catch { /* storage full or blocked (private mode) — not worth surfacing mid-flight */ }
}

function enqueue(userId: string, payload: QueuedScoreUpsert["payload"]): number {
  const queue = readScoreQueue(userId);
  // A later answer to the SAME card fully supersedes an earlier queued one for it —
  // only the final scores_json needs to reach the server, not every intermediate
  // step, so this collapses by card_id instead of growing unboundedly across a
  // whole offline session.
  const prior=queue.find(item=>item.payload.user_id===userId&&item.payload.card_id===payload.card_id)?.payload;
  const next = queue.filter((q) => q.payload.card_id !== payload.card_id);
  const merged={...payload,...(payload.reflex_time_total_ms===undefined&&prior?.reflex_time_total_ms!==undefined?{reflex_time_total_ms:prior.reflex_time_total_ms}:{}),
    ...(payload.reflex_attempts===undefined&&prior?.reflex_attempts!==undefined?{reflex_attempts:prior.reflex_attempts}:{})};
  next.push({ id: makeId(), payload:merged });
  writeScoreQueue(userId, next);
  return next.length;
}

/**
 * Tries the real upsert; on ANY failure (offline, a flaky connection, a request
 * that hangs, even a transient server error) it queues the write instead of
 * losing it — callers should treat this as "handled either way," since the
 * caller's own optimistic local state update (setCards) is what the user
 * actually sees change.
 */
export async function upsertScoreOrQueue(
  userId: string,
  payload: QueuedScoreUpsert["payload"],
  canSend:()=>boolean=()=>true,
): Promise<{ queued: boolean; pendingCount: number }> {
  if(payload.user_id!==userId)throw new Error("Study score account mismatch");
  return scoreWrites.run(userId,payload.card_id,async()=>{
    if (!canSend() || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return { queued:true,pendingCount:enqueue(userId,payload) };
    }
    try {
      const prior=readScoreQueue(userId).find(item=>item.payload.user_id===userId&&item.payload.card_id===payload.card_id)?.payload;
      const outgoing={...payload,...(payload.reflex_time_total_ms===undefined&&prior?.reflex_time_total_ms!==undefined?{reflex_time_total_ms:prior.reflex_time_total_ms}:{}),
        ...(payload.reflex_attempts===undefined&&prior?.reflex_attempts!==undefined?{reflex_attempts:prior.reflex_attempts}:{})};
      const { error }=await postScore(outgoing);
      if(error)return {queued:true,pendingCount:enqueue(userId,outgoing)};
      // The latest confirmed cumulative score supersedes queued older totals
      // for this exact card. Never replay an older queue row after this write.
      confirmed.set(scoreKey(userId,payload.card_id),outgoing);
      const latest=readScoreQueue(userId);
      const remaining=latest.filter(entry=>!isSuperseded(entry.payload,outgoing));
      if(remaining.length!==latest.length)writeScoreQueue(userId,remaining);
      if(canSend())void flushScoreQueue(userId,canSend).catch(()=>{});
      return {queued:false,pendingCount:readScoreQueue(userId).length};
    }catch{
      return {queued:true,pendingCount:enqueue(userId,payload)};
    }
  });
}

/**
 * Drains the queue, syncing what it can without letting one bad entry block
 * everything behind it. Two different failure shapes are handled differently:
 * - The request throws (timeout, offline, a dropped connection) — connectivity
 *   itself is the problem, so stop entirely; every other entry would fail the
 *   same way right now anyway.
 * - The server responds with an error — connectivity is fine, this one payload
 *   was rejected, so skip it (leave it queued, in case something about the data
 *   changes and it starts succeeding later) and keep going.
 * Only ever removes entries it personally just confirmed synced, re-reading the
 * queue right before that final write — a card graded WHILE this flush was still
 * running enqueues independently via the same read-modify-write pattern, and
 * writing back a stale snapshot taken at the start would silently erase it.
 */
export async function flushScoreQueue(userId:string,canSend:()=>boolean=()=>true):Promise<{flushed:number;remaining:number}>{
  const queue=readScoreQueue(userId);
  let flushed=0;
  for(const entry of queue){
    if(!canSend())break;
    const result=await scoreWrites.run(userId,entry.payload.card_id,async()=>{
      if(!canSend())return "stop";
      // Another grade/flush may have replaced or acknowledged this queued ID
      // while we were waiting for the same-card write lock.
      const live=readScoreQueue(userId).find(item=>item.id===entry.id);
      if(!live||live.payload.user_id!==userId)return "skip";
      const newer=confirmed.get(scoreKey(userId,live.payload.card_id));
      if(newer&&isSuperseded(live.payload,newer)){
        writeScoreQueue(userId,readScoreQueue(userId).filter(item=>item.id!==live.id));
        return "skip";
      }
      try{
        const {error}=await postScore(live.payload);
        if(error){console.error("Offline queue: server rejected card "+live.payload.card_id+", leaving it queued:",error.message);return "skip";}
        confirmed.set(scoreKey(userId,live.payload.card_id),live.payload);
        writeScoreQueue(userId,readScoreQueue(userId).filter(item=>item.id!==live.id));
        return "flushed";
      }catch{return "stop";}
    });
    if(result==="stop")break;
    if(result==="flushed")flushed++;
  }
  return {flushed,remaining:readScoreQueue(userId).length};
}
