import {supabase,createScopedReadClient} from "./supabase";
import {scopedReadToken,settleBeforeAbort} from "./cardsCriticalRead";
import type {CountReceipt,CountSkill} from "./routineCountModel";
import {COUNT_SKILLS,countReceipt,normalizeTargets} from "./routineCountModel";
type Counts=Record<CountSkill,number>;
export type TargetRow=Counts&{revision:number};
export type Snapshot={counts:Counts;receipts:CountReceipt[];reviews:string[];rescue:string[];targets:TargetRow|null};
function parseReceipt(x:unknown):CountReceipt{const r=x as CountReceipt;return countReceipt(r.source,r.unit_id,r.study_date)}
function parseTarget(x:unknown):TargetRow|null{
 if(x===null)return null;const row=x as TargetRow;
 if(!row||!Number.isSafeInteger(row.revision)||row.revision<=0||COUNT_SKILLS.some(k=>!Number.isInteger(row[k])||row[k]<0||row[k]>100))throw Error("Invalid goals response");
 return {...normalizeTargets(row),revision:row.revision};
}
function parseSnapshot(value:unknown):Snapshot{
 const x=value as Snapshot;
 if(!x||!x.counts||COUNT_SKILLS.some(k=>!Number.isSafeInteger(x.counts[k])||x.counts[k]<0)||!Array.isArray(x.receipts)||!Array.isArray(x.reviews)||!Array.isArray(x.rescue)||x.reviews.some(v=>typeof v!=="string")||x.rescue.some(v=>typeof v!=="string"))throw Error("Invalid count snapshot");
 return {counts:x.counts,receipts:x.receipts.map(parseReceipt),reviews:x.reviews,rescue:x.rescue,targets:parseTarget(x.targets)};
}
export function createCountLane(account:string,isCurrent:()=>boolean){
 const lifetime=new AbortController();
 const {data:{subscription}}=supabase.auth.onAuthStateChange((kind,session)=>{
  // INITIAL_SESSION can be null while auth restores the already scoped account.
  // Every operation still requires a matching valid session before and after RPC.
  if(kind==="INITIAL_SESSION"&&!session)return;
  if(kind==="SIGNED_OUT"||kind==="PASSWORD_RECOVERY"||session?.user.id!==account)lifetime.abort();
 });
 const verify=()=>{if(lifetime.signal.aborted||!isCurrent())throw Error("Count account changed");};
 async function operation<T>(run:(client:ReturnType<typeof createScopedReadClient>,signal:AbortSignal)=>Promise<T>){
  verify();const controller=new AbortController(),stop=()=>controller.abort();lifetime.signal.addEventListener("abort",stop,{once:true});
  const timeout=setTimeout(stop,10000);const signal=controller.signal;
  try{return await settleBeforeAbort((async()=>{
   const {data,error}=await supabase.auth.getSession();verify();if(signal.aborted||error)throw Error("Count session unavailable");
   const token=scopedReadToken(data.session,account);
   const client=createScopedReadClient(async()=>{verify();if(signal.aborted)throw Error("Count operation expired");return token;});
   const result=await run(client,signal);
   verify();if(signal.aborted)throw Error("Count operation expired");
   const fresh=await supabase.auth.getSession();verify();if(signal.aborted||fresh.error)throw Error("Count ACK unavailable");
   scopedReadToken(fresh.data.session,account);return result;
  })(),signal);}finally{clearTimeout(timeout);lifetime.signal.removeEventListener("abort",stop);controller.abort();}
 }
 return {
  current(){return !lifetime.signal.aborted&&isCurrent()},
  close(){lifetime.abort();subscription.unsubscribe()},
  append(rows:CountReceipt[]){return operation(async(client,signal)=>{
   if(!rows.length||rows.length>50)throw Error("Invalid count batch");
   const {data,error}=await client.rpc("routine_count_append",{p_rows:rows}).abortSignal(signal);if(error||!Array.isArray(data))throw error??Error("Invalid count ACK");return data.map(parseReceipt);
  });},
  snapshot(day:string,receipts:CountReceipt[],reviews:string[],rescue:string[]){return operation(async(client,signal)=>{
   const {data,error}=await client.rpc("routine_count_sync_snapshot",{p_day:day,p_receipts:receipts,p_reviews:reviews,p_rescue:rescue}).abortSignal(signal);if(error)throw error;return parseSnapshot(data);
  });},
  saveTargets(values:Counts,expected:TargetRow|null){return operation(async(client,signal)=>{
   const revision=expected?expected.revision+1:1;
   if(!Number.isSafeInteger(revision))throw Error("Goal revision limit");
   const query=expected?client.from("routine_count_targets").update({...values,revision}).eq("user_id",account).eq("revision",expected.revision):client.from("routine_count_targets").insert({...values,user_id:account,revision});
   const {data,error}=await query.select("revision,vocabulary,grammar,reading,listening,speaking").abortSignal(signal).maybeSingle();
   if(error||!data)throw error??Error("Goals changed on another device. Refresh and retry.");return parseTarget(data)!;
  });}
 };
}
