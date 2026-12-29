import {emptySyncState,type SyncIntent,type PendingIntent,type SyncState} from "./readAloudSyncState";
import {appendIntent,appendCountedReadAloudIntent,acknowledgeOutbox,optimisticSyncView,replaceBlockedIntent,type Outbox} from "./readAloudSyncOutbox";
import {parseSyncRow,flushReadAloudIntents,type SyncTransport} from "./readAloudSyncTransport";
import type {LegacyBackup} from "./readAloudSyncLegacy";
export const SYNC_READ_TTL=180_000, SYNC_DELAY=30_000, SYNC_MAX_DELAY=60_000;
export type SyncStatus="local"|"syncing"|"synced"|"offline"|"review"|"error";
type LocalTransaction=(change:(current:Outbox)=>Outbox)=>Promise<Outbox>;
type Config={userId:string;api:SyncTransport;local:LocalTransaction;isCurrent:()=>boolean;online:()=>boolean;onState:(state:SyncState,status:SyncStatus,conflict:string|null,pending:PendingIntent[],blocked?:PendingIntent,revision?:number|null)=>void;now?:()=>number;setTimer?:(callback:()=>void,ms:number)=>ReturnType<typeof setTimeout>;clearTimer?:(timer:ReturnType<typeof setTimeout>)=>void};
export function createReadAloudCoordinator(c:Config){
  const now=c.now??Date.now,setTimer=c.setTimer??setTimeout,clearTimer=c.clearTimer??clearTimeout;
  let lastPublished:SyncState=emptySyncState(),lastPending:PendingIntent[]=[],lastBlocked:PendingIntent|undefined,lastRevision:number|null=null;
  let closed=false,dirtySince:number|null=null,timer:ReturnType<typeof setTimeout>|null=null,inflight:Promise<void>|null=null,rerun=false;
  const live=()=>!closed&&c.isCurrent();
  const guard=()=>{if(!live())throw new DOMException("Account changed","AbortError");};
  const local=(fn:(current:Outbox)=>Outbox)=>c.local(current=>{guard();if(current.userId!==c.userId)throw Error("Account mismatch");return fn(current);});
  function publish(current:Outbox,status?:SyncStatus,error?:string){
    if(!live())return;
    const view=optimisticSyncView(current,emptySyncState());
    lastPublished=view.state;lastPending=current.pending;lastBlocked=view.conflict?current.pending[view.accepted]:undefined;lastRevision=current.confirmed?.revision??null;
    c.onState(view.state,error?status??"error":view.conflict?"review":status??(current.pending.length?(c.online()?"local":"offline"):current.lastReadAt===undefined?"local":"synced"),error??view.conflict,current.pending,view.conflict?current.pending[view.accepted]:undefined,current.confirmed?.revision??null);
  }
  function clear(){if(timer!==null){clearTimer(timer);timer=null;}}
  function arm(){
    if(!live()||!c.online())return;
    if(dirtySince===null)dirtySince=now();
    clear();timer=setTimer(()=>{timer=null;void refresh(true);},Math.max(0,Math.min(SYNC_DELAY,dirtySince+SYNC_MAX_DELAY-now())));
  }
  async function execute(flush:boolean){
    let current=await local(x=>x);guard();publish(current);
    if(!c.online()){publish(current,"offline");return;}
    try{
      if(flush&&current.pending.length){
        publish(current,"syncing");
        const result=await flushReadAloudIntents(c.api,current.lastReadAt===undefined?undefined:current.confirmed,current.pending,live);
        guard();
        current=await local(x=>({...acknowledgeOutbox(x,result.row),lastReadAt:result.row===null?undefined:now()}));
        guard();publish(current,result.conflict?"review":undefined,result.conflict??undefined);
        dirtySince=current.pending.length?now():null;
        if(current.pending.length&&!result.conflict)arm();
        return;
      }
      if(current.lastReadAt===undefined||now()<current.lastReadAt||now()-current.lastReadAt>=SYNC_READ_TTL){
        publish(current,"syncing");const raw=await c.api.read();guard();
        const row=raw===null?null:await parseSyncRow(raw);
        if(raw!==null&&!row)throw Error("Cloud data invalid; local work retained");
        current=await local(x=>({...acknowledgeOutbox(x,row),lastReadAt:now()}));guard();publish(current);
      }
      if(current.pending.length&&!optimisticSyncView(current,emptySyncState()).conflict)arm();
    }catch(error){
      if(!live())return;
      // Unknown network outcome: never drop pending work, force a fresh read
      // before next CAS replay. Keep confirmed snapshot for optimistic display.
      current=await local(x=>({...x,lastReadAt:undefined}));guard();
      publish(current,c.online()?"error":"offline","Sync not confirmed; local changes retained. Retry when ready.");
    }
  }
  function refresh(flush=false):Promise<void>{
    if(!live())return Promise.resolve();
    if(inflight){if(flush)rerun=true;return inflight;}
    if(flush)clear();
    inflight=(async()=>{try{await execute(flush);}catch(error){if(live())c.onState(lastPublished,"error","Local storage unavailable; no save confirmed",lastPending,lastBlocked,lastRevision);}
      finally{inflight=null;if(rerun&&live()){rerun=false;void refresh(true);}}})();
    return inflight;
  }
  return {
    async initialize(backup:LegacyBackup,legacy:SyncState,onLocalReady?:(current:Outbox)=>void){
      const current=await local(x=>x.legacyQueued?x:!legacy.active&&!legacy.shelf.length?{...x,legacyBackup:backup,legacyQueued:true,legacyAcknowledged:true}:appendIntent({...x,legacyBackup:backup},{kind:"import",state:legacy}));
      guard();onLocalReady?.(current);publish(current);if(current.pending.length)arm();await refresh(false);
    },
    async mutate(intent:SyncIntent,retainConflict=false,routineDay?:string){
      let accepted=false;
      const current=await local(x=>{
        if(routineDay!==undefined){const next=appendCountedReadAloudIntent(x,intent,routineDay);accepted=next!==x;return next;}
        const next=appendIntent(x,intent),view=optimisticSyncView(next,emptySyncState());
        if(view.conflict&&!retainConflict)return x;
        accepted=true;return next;
      });
      guard();publish(current);if(accepted)arm();return accepted;
    },
    async resolve(expected:PendingIntent,replacement:SyncIntent){
      // Commit earlier safe intents before replacing only the reviewed conflict.
      await refresh(true);guard();
      const current=await local(x=>replaceBlockedIntent(x,expected,replacement));
      guard();publish(current);await refresh(true);
    },
    async reloadLocal(){const current=await local(x=>x);guard();publish(current);if(current.pending.length&&!optimisticSyncView(current,emptySyncState()).conflict)arm();},
    refresh,
    close(){closed=true;clear();}
  };
}
