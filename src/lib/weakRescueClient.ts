import {createActivityReadCache,activityKey,sgActivityDay} from "./activityReadCache";
import {createScopedReadClient} from "./supabase";
import {createWeakRescueOutbox,createWeakRescueFlush} from "./weakRescueOutbox";
import {createWeakRescueTransport} from "./weakRescueSupabase";
import {rescueProgress,type RescueRound} from "./weakRescueProgress";

export const WEAK_RESCUE_UPDATED="flashkado:weak-rescue-updated";
export type RescueProgressView=ReturnType<typeof rescueProgress>;
export type RecurringMistake={card_id:string;japanese:string;reading:string;english:string;choice:string;attempts:number;last_day:string};
type RemoteProgress={eligible_ids:string[];completed_ids:string[]};
type Token=()=>Promise<string>;
const progress=createActivityReadCache<RemoteProgress>();
const recurring=createActivityReadCache<RecurringMistake[]>();
const flights=new Map<string,Promise<number>>();
const TTL=180_000;
const key=(uid:string,day:string)=>activityKey(uid,day);
export function invalidateRescueProgress(uid:string,day=sgActivityDay()){progress.invalidate(key(uid,day))}
export function invalidateRescueRoundHistory(uid:string,day=sgActivityDay()){invalidateRescueProgress(uid,day);recurring.invalidate(key(uid,sgActivityDay()))}
function publish(uid:string,day:string){
  invalidateRescueRoundHistory(uid,day);
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(WEAK_RESCUE_UPDATED,{detail:{userId:uid,day}}));
}
function localRounds(uid:string){try{return createWeakRescueOutbox(localStorage,uid).list()}catch{return []}}
function legacyCompleted(uid:string,day:string):string[]{
  try{const rows=JSON.parse(localStorage.getItem("flashkado-rescue-completed-"+uid+"-"+day)||"[]");return Array.isArray(rows)?rows.filter((x:unknown)=>typeof x==="string"):[]}catch{return []}
}
// Old local markers remain device-local (never silently manufacture a cloud
// round or a confusion pair). Only current valid eligible ids may participate.
export function overlayRescueProgress(uid:string,day:string,remote:RemoteProgress):RescueProgressView{
  const valid=new Set([...remote.eligible_ids,...remote.completed_ids]);
  const pending=[...legacyCompleted(uid,day),...localRounds(uid).filter(r=>r.study_date===day).flatMap(r=>r.completed_card_ids)].filter(id=>valid.has(id));
  return rescueProgress(remote.eligible_ids,remote.completed_ids,pending);
}
function readClient(token:Token){return createScopedReadClient(token)}
export async function readWeakRescueProgress(uid:string,day:string,token:Token):Promise<RescueProgressView>{
  await token(); // even a cached account result requires a current session
  const remote=await progress.read(key(uid,day),TTL,async()=>{
    const {data,error}=await readClient(token).rpc("weak_rescue_progress",{p_today:day}).abortSignal(AbortSignal.timeout(10000));
    await token();
    const row=data?.[0] as RemoteProgress|undefined;
    if(error||!row||!Array.isArray(row.eligible_ids)||!Array.isArray(row.completed_ids))throw error??Error("Rescue progress unavailable");
    return row;
  });
  await token();return overlayRescueProgress(uid,day,remote);
}
export async function readWeakRescueRecurring(uid:string,day:string,token:Token):Promise<RecurringMistake[]>{
  await token();
  const rows=await recurring.read(key(uid,day),TTL,async()=>{
    const {data,error}=await readClient(token).rpc("weak_rescue_recurring",{p_today:day}).abortSignal(AbortSignal.timeout(10000));
    await token();if(error)throw error;
    return ((data??[]) as RecurringMistake[]).slice(0,12);
  });
  await token();return rows;
}
export function saveWeakRescueRound(uid:string,row:RescueRound){
  createWeakRescueOutbox(localStorage,uid).save(row);publish(uid,row.study_date);
}
// One account flight, at most 10 immutable rounds. No RPC when queue empty,
// offline, or before a verified current JWT. ACK is exact payload match.
export function flushWeakRescueRounds(uid:string,token:Token,isCurrent:()=>boolean):Promise<number>{
  if(!isCurrent()||typeof navigator==="undefined"||!navigator.onLine)return Promise.resolve(0);
  if(!localRounds(uid).length)return Promise.resolve(0);
  const old=flights.get(uid);if(old)return old;
  const task=(async()=>{
    await token();if(!isCurrent())return 0;
    const abort=AbortSignal.timeout(12000);
    const local=createWeakRescueOutbox(localStorage,uid);
    const rows=local.list().slice(0,10);
    const flush=createWeakRescueFlush(local,createWeakRescueTransport(uid,token,isCurrent,abort),isCurrent,()=>navigator.onLine);
    const ack=await flush();if(ack&&isCurrent())for(const day of new Set(rows.map(r=>r.study_date)))publish(uid,day);
    return ack;
  })();
  flights.set(uid,task);
  const clear=()=>{if(flights.get(uid)===task)flights.delete(uid)};void task.then(clear,clear);
  return task;
}
export function countPendingRescueRounds(uid:string){return localRounds(uid).length}
