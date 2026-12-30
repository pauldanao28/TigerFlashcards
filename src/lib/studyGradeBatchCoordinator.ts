// Draft transport-independent client. No production endpoint or active caller.
import {acquireGradeLease,pendingBatch,releaseGradeLease,settleLeasedGradeBatch,shouldFlushGrades,type GradeBatchResult,type GradeEvent,type GradeIntent,type GradeOutbox,type GradeScore} from "./studyGradeBatchModel";
import type {GradeOutboxStore} from "./studyGradeBatchOutbox";
type Trigger=Parameters<typeof shouldFlushGrades>[3];
type Options={account:string;store:GradeOutboxStore;id:()=>string;now:()=>number;online:()=>boolean;isCurrent:()=>boolean;send:(events:GradeEvent[],signal:AbortSignal)=>Promise<GradeBatchResult>;onState:(state:GradeOutbox)=>void;onError:(message:string)=>void;requestMs?:number};
export function createGradeDraftCoordinator(o:Options){
  let running:Promise<boolean>|null=null,closed=false,inFlight:AbortController|null=null;
  let failures=0,retryAfter=0;
  const live=()=>!closed&&o.isCurrent();
  const publish=(s:GradeOutbox)=>{if(live())o.onState(s);};
  const error=(message:string)=>{if(live())o.onError(message);};
  const append=async(intent:GradeIntent,baseline:GradeScore)=>{
    if(!live())throw Error("Study account changed");
    const result=await o.store.append(o.account,intent,baseline);
    publish(result.state);return result;
  };
  const cycle=async(trigger:Trigger):Promise<boolean>=>{
    if(!live()||!o.online())return false;
    const leaseId=o.id(),now=o.now();
    if(trigger==="timer"&&now<retryAfter)return false;
    let leased:GradeOutbox|undefined;
    try{
      leased=await o.store.mutate(o.account,state=>live()&&shouldFlushGrades(state,now,o.online(),trigger)?acquireGradeLease(state,leaseId,now):state);
      if(!live()||leased.lease?.id!==leaseId)return false;
      const sent=pendingBatch(leased);
      if(!sent.length)return false;
      const abort=new AbortController();inFlight=abort;
      let timer:ReturnType<typeof setTimeout>|undefined;
      let result:GradeBatchResult;
      try{
        result=await Promise.race([o.send(sent,abort.signal),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(Error("Study batch timed out"));},Math.min(15_000,o.requestMs??6_000));})]);
      }finally{clearTimeout(timer);if(inFlight===abort)inFlight=null;}
      if(!live())return false;
      const settled=await o.store.mutate(o.account,state=>live()?settleLeasedGradeBatch(state,leaseId,sent,result):state);
      if(!live())return false;
      publish(settled);failures=0;retryAfter=0;
      // The caller still verifies the existing recorded-pass streak contract.
      return settled.pending.length===0&&settled.conflicts.length===0;
    }catch(e){
      failures=Math.min(6,failures+1);retryAfter=o.now()+Math.min(60_000,1_000*2**failures)+Math.floor(Math.random()*500);
      error(e instanceof Error?e.message:"Study batch failed; local data retained");return false;
    }finally{
      if(leased?.lease?.id===leaseId){try{const next=await o.store.mutate(o.account,state=>releaseGradeLease(state,leaseId));publish(next);}catch{/* lease expires; pending remains */}}
    }
  };
  const flush=(trigger:Trigger="timer")=>{
    if(running)return running;
    running=cycle(trigger).finally(()=>{running=null;});return running;
  };
  const close=()=>{closed=true;inFlight?.abort();};
  return {append,flush,close};
}
