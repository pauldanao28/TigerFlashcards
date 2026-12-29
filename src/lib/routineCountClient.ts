import {countDay,countReceipt,countReceiptKey,type CompletionSource,type CountReceipt} from "./routineCountModel";
import {countIdb} from "./routineCountIdb";
export const COUNT_SOURCE_UPDATED="flashkado:count-source-updated";
export const COUNT_SOURCE_ERROR="flashkado:count-source-error";
let sessionAccount:string|null=null,generation=0;
export function bindCountAccount(account:string|null){if(sessionAccount!==account){sessionAccount=account;generation++;}}
export function routineCountAccountIsCurrent(account:string){return !!account&&account===sessionAccount;}
export function countSourceChanged(account:string){if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(COUNT_SOURCE_UPDATED,{detail:{account}}));}
function notifyFailure(account:string,error:unknown,durable:boolean){
 if(typeof window==="undefined")return;
 const detail=error instanceof Error?error.message:"Count storage unavailable";
 window.dispatchEvent(new CustomEvent(COUNT_SOURCE_ERROR,{detail:{account,message:(durable?"Activity saved in recovery storage. ":"Activity retained in memory; do not close until saved locally. ")+detail}}));
}
// The fallback is a small, owner-scoped local journal, not an extra cloud
// write or an additional score. Capture the original day/identity before any
// async operation; the source can advance without losing its accepted unit.
// Keep the backup until the immutable Count IDB key exists durably.
const recoveryPrefix=(account:string)=>"flashkado-count-recovery-v1:"+encodeURIComponent(account)+":";
const recoveryKey=(account:string,r:CountReceipt)=>recoveryPrefix(account)+encodeURIComponent(countReceiptKey(r));
const memory=new Map<string,Map<string,CountReceipt>>();
// A separate account-scoped flag records actual durability, not a last event
// message. Ordinary provider collection must not erase this safety warning.
const memoryOnly=new Map<string,Set<string>>();
export function routineMemoryOnlyWarning(account:string){
 return routineCountAccountIsCurrent(account)&&!!memoryOnly.get(account)?.size?"Activity retained in memory; do not close until saved locally.":undefined;
}
function setMemoryOnly(account:string,key:string,value:boolean){
 let keys=memoryOnly.get(account);
 if(value){if(!keys){keys=new Set();memoryOnly.set(account,keys)}keys.add(key);}
 else if(keys){keys.delete(key);if(!keys.size)memoryOnly.delete(account);}
}
function journal(account:string){let m=memory.get(account);if(!m){m=new Map();memory.set(account,m)}return m;}
function parseBackup(account:string,key:string,raw:string):CountReceipt{
 const x=JSON.parse(raw),row=countReceipt(x.source,x.unit_id,x.study_date);
 if(recoveryKey(account,row)!==key)throw Error("Activity recovery key mismatch");
 return row;
}
function retain(account:string,input:CountReceipt){
 const key=recoveryKey(account,input),m=journal(account),previouslyMemoryOnly=!!memoryOnly.get(account)?.has(key);
 let receipt=m.get(key)??input,durable=false;
 // Keep an in-memory copy first. If both local persistence stores fail, the
 // explicit retry can still recover this same envelope in this open session.
 m.set(key,receipt);
 try{
  const raw=localStorage.getItem(key);
  if(raw!==null)receipt=parseBackup(account,key,raw);
  else localStorage.setItem(key,JSON.stringify(receipt));
  durable=true;m.set(key,receipt);
 }catch{/* IDB remains the primary durable store; retain in memory on failure. */}
 setMemoryOnly(account,key,!durable);
 return {key,receipt,durable,previouslyMemoryOnly};
}
function clearBackup(account:string,key:string,receipt:CountReceipt){
 let cleared=true;
 const m=memory.get(account),same=(r:CountReceipt)=>countReceiptKey(r)===countReceiptKey(receipt)&&r.study_date===receipt.study_date;
 // Only remove the exact copied envelope. Concurrent tabs may already have
 // replayed or replaced their own observed date; keep any differing backup.
 try{
  const raw=localStorage.getItem(key);
  if(raw!==null){if(same(parseBackup(account,key,raw)))localStorage.removeItem(key);else cleared=false;}
 }catch{cleared=false;/* The destination is durable. A retained source is safe to replay. */}
 // Both an insert and a known immutable duplicate are durable. Cleanup
 // failure cannot resurrect a memory-only warning for a saved exact unit.
 setMemoryOnly(account,key,false);
 const prior=m?.get(key);if(prior&&same(prior))m?.delete(key);
 if(m?.size===0)memory.delete(account);
 return cleared;
}
function listBackups(account:string){
 const found=new Map(memory.get(account)??[]),prefix=recoveryPrefix(account);
 let invalid=false;
 try{
  for(let i=0;i<localStorage.length;i++){
   const key=localStorage.key(i);if(!key?.startsWith(prefix))continue;
   const raw=localStorage.getItem(key);if(raw===null)continue;
   try{found.set(key,parseBackup(account,key,raw));}catch{invalid=true;}
  }
 }catch{/* A blocked optional backup store must not block ordinary IDB. */}
 return {rows:[...found.entries()],invalid};
}
const flights=new Map<string,Promise<boolean>>();
function persist(account:string,key:string,receipt:CountReceipt){
 const prior=flights.get(key);if(prior)return prior;
 const task=countIdb(account).record(receipt);
 flights.set(key,task);
 void task.then(()=>{if(flights.get(key)===task)flights.delete(key)},()=>{if(flights.get(key)===task)flights.delete(key)});
 return task;
}
// Called by the account provider on mount, dirty wake, explicit Retry sync,
// and reconnect. One bounded group per local pass; no Supabase call here.
export async function drainRoutineCompletionRecovery(account:string,isCurrent:()=>boolean){
 if(!routineCountAccountIsCurrent(account)||!isCurrent())return {more:false};
 const startedGeneration=generation,current=()=>routineCountAccountIsCurrent(account)&&generation===startedGeneration&&isCurrent();
 const {rows,invalid}=listBackups(account);
 let transferred=0,cleanupBlocked=false;
 for(const [key,receipt] of rows.slice(0,50)){
  if(!current())break;
  await persist(account,key,receipt); // false is a known durable duplicate
  if(!current())break;
  if(!clearBackup(account,key,receipt))cleanupBlocked=true;transferred++;
 }
 if(cleanupBlocked&&current())throw Error("Activity is saved; recovery cleanup is temporarily unavailable.");
 if(invalid&&current())throw Error("An activity recovery record needs attention; other valid records retained.");
 return {more:rows.length>transferred};
}
export async function recordRoutineCompletion(account:string,source:CompletionSource,unitId:string,day=countDay()){
 if(!routineCountAccountIsCurrent(account))return false;
 const startedGeneration=generation,current=()=>routineCountAccountIsCurrent(account)&&generation===startedGeneration;
 let entry:ReturnType<typeof retain>|undefined;
 try{
  entry=retain(account,countReceipt(source,unitId,day));
  if(!entry.durable&&current())countSourceChanged(account);
  const added=await persist(account,entry.key,entry.receipt);
  if(current()){const warned=memoryOnly.get(account)?.has(entry.key);clearBackup(account,entry.key,entry.receipt);if(added||warned||entry.previouslyMemoryOnly)countSourceChanged(account);}
  return true; // inserted or already durably present
 }catch(error){
  if(current()){
   // The notification lets the provider recover without replaying the quiz.
   if(entry)countSourceChanged(account);
   if(entry)notifyFailure(account,error,entry.durable);
   else if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(COUNT_SOURCE_ERROR,{detail:{account,message:error instanceof Error?error.message:"Invalid activity completion"}}));
  }
  return entry?.durable??false;
 }
}
export function sameReceipt(a:CountReceipt,b:CountReceipt){return a.source===b.source&&a.unit_id===b.unit_id;}
