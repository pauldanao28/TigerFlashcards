// In-memory, account + deck + card-scoped score snapshots. This fence is
// deliberately separate from the persisted offline score queue and grade events.
export type StudyScorePayload={user_id:string;card_id:string;scores_json:unknown;updated_at:string;reflex_time_total_ms?:number;reflex_attempts?:number};
type ScoreTicket={scope:string;payload:StudyScorePayload;id:number};
type ScopeState={latest:Map<string,ScoreTicket>;pending:Set<ScoreTicket>;deferred:boolean;force:boolean};
export function createStudyScoreFence(){
  let sequence=0;
  const scopes=new Map<string,ScopeState>();
  const get=(scope:string)=>{
    let entry=scopes.get(scope);
    if(!entry){entry={latest:new Map(),pending:new Set(),deferred:false,force:false};scopes.set(scope,entry);}
    return entry;
  };
  const prune=(scope:string,entry:ScopeState)=>{if(!entry.latest.size&&!entry.pending.size&&!entry.deferred)scopes.delete(scope);};
  return {
    begin(scope:string,payload:StudyScorePayload){
      const entry=get(scope),previous=entry.latest.get(payload.card_id)?.payload;
      const snapshot={...payload,
        ...(payload.reflex_time_total_ms===undefined&&previous?.reflex_time_total_ms!==undefined?{reflex_time_total_ms:previous.reflex_time_total_ms}:{}),
        ...(payload.reflex_attempts===undefined&&previous?.reflex_attempts!==undefined?{reflex_attempts:previous.reflex_attempts}:{})};
      const ticket={scope,payload:snapshot,id:++sequence};
      entry.latest.set(payload.card_id,ticket);
      entry.pending.add(ticket);
      return ticket;
    },
    latest(scope:string,cardId:string){return scopes.get(scope)?.latest.get(cardId)?.payload;},
    hasPending(scope:string){return !!scopes.get(scope)?.pending.size;},
    deferIfPending(scope:string,force=false){
      const entry=scopes.get(scope);
      if(!entry?.pending.size)return false;
      entry.deferred=true;entry.force ||= force;return true;
    },
    settle(ticket:ScoreTicket){
      const entry=scopes.get(ticket.scope);
      if(!entry||!entry.pending.delete(ticket))return {refresh:false,force:false};
      if(entry.pending.size||!entry.deferred)return {refresh:false,force:false};
      const result={refresh:true,force:entry.force};
      entry.deferred=false;entry.force=false;
      prune(ticket.scope,entry);
      return result;
    },
    // Do not discard a successfully sent local score until the actual server
    // row reflects it. Keep the newest cumulative score if a stale queued
    // snapshot or delayed server read races a later grade.
    resolve(scope:string,cardId:string,server:StudyScorePayload|undefined,queued:StudyScorePayload|undefined):StudyScorePayload|undefined{
      const entry=scopes.get(scope),ticket=entry?.latest.get(cardId);
      if(!ticket||!entry)return queued;
      const local=ticket.payload;
      const desired=queued&&scoreCovers(queued,local)?queued:local;
      const pending=[...entry.pending].some(t=>t.payload.card_id===cardId);
      if(!pending&&!queued&&server&&scoreCovers(server,desired)){
        entry.latest.delete(cardId);prune(scope,entry);return undefined;
      }
      return desired;
    },
  };
}

// Never retire an optimistic score on a server response with fewer cumulative
// attempts/passes/fails, even if returned after an upsert resolves.
function scoreCovers(actual:StudyScorePayload,desired:StudyScorePayload){
  if(actual.user_id!==desired.user_id||actual.card_id!==desired.card_id)return false;
  const actualTime=Date.parse(actual.updated_at),desiredTime=Date.parse(desired.updated_at);
  if(!Number.isFinite(actualTime)||!Number.isFinite(desiredTime)||actualTime<desiredTime)return false;
  const a=actual.scores_json as Record<string,Record<string,number>>|null|undefined;
  const d=desired.scores_json as Record<string,Record<string,number>>|null|undefined;
  if(!a||!d)return false;
  for(const direction of ["jp_to_en","en_to_jp"]){
    for(const field of ["pass","fail","total"]){
      const av=a[direction]?.[field],dv=d[direction]?.[field];
      if(typeof av!=="number"||typeof dv!=="number"||!Number.isFinite(av)||!Number.isFinite(dv)||av<dv)return false;
    }
  }
  if(desired.reflex_attempts!==undefined&&(actual.reflex_attempts??0)<desired.reflex_attempts)return false;
  if(desired.reflex_time_total_ms!==undefined&&(actual.reflex_time_total_ms??0)<desired.reflex_time_total_ms)return false;
  return true;
}

// Same account/card direct and queued upserts run in invocation order. No
// intermediate online grade is dropped; a failed write uses the existing queue.
export function createStudyScoreWriteSequencer(){
  const tails=new Map<string,Promise<void>>();
  return {run<T>(userId:string,cardId:string,work:()=>Promise<T>):Promise<T>{
    const key=JSON.stringify([userId,cardId]);
    const prior=tails.get(key)??Promise.resolve();
    const task=prior.then(work,work);
    const tail=task.then(()=>{},()=>{});
    tails.set(key,tail);
    void tail.then(()=>{if(tails.get(key)===tail)tails.delete(key);});
    return task;
  }};
}
