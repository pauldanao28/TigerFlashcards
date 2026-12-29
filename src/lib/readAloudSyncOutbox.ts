import { replaySyncIntents, type PendingIntent, type SyncIntent, type SyncState } from "./readAloudSyncState";
import type { LegacyBackup } from "./readAloudSyncLegacy";
import type { SyncRow } from "./readAloudSyncTransport";

export type Outbox={userId:string;device:string;nextSeq:number;confirmed:SyncRow|null|undefined;pending:PendingIntent[];legacyQueued:boolean;legacyAcknowledged:boolean;legacyBackup?:LegacyBackup;lastReadAt?:number};
const DB="flashkado-read-aloud-sync-v1",STORE="accounts";
const init=(userId:string):Outbox=>({userId,device:crypto.randomUUID(),nextSeq:1,confirmed:undefined,pending:[],legacyQueued:false,legacyAcknowledged:false});
function openOutbox():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>req.result.createObjectStore(STORE,{keyPath:"userId"});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error("Read Aloud local database is blocked"));
  });
}
// A readwrite transaction serializes same-origin tabs without Web Locks.
// Do not await inside mutation: sequence assignment and pending write atomic.
export async function mutateOutbox(userId:string,change:(current:Outbox)=>Outbox):Promise<Outbox>{
  if(!userId)throw Error("Missing account");
  const db=await openOutbox();
  try{return await new Promise<Outbox>((resolve,reject)=>{
    const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);
    let result:Outbox;
    const get=store.get(userId);
    get.onsuccess=()=>{
      try{
        const current=(get.result??init(userId)) as Outbox;
        if(current.userId!==userId)throw Error("Local account mismatch");
        result=change(current);
        if(result.userId!==userId)throw Error("Local account mismatch");
        store.put(result);
      }catch(e){tx.abort();reject(e);}
    };
    tx.oncomplete=()=>resolve(result);
    tx.onerror=()=>reject(tx.error);
    tx.onabort=()=>reject(tx.error??Error("Read Aloud local transaction aborted"));
  });}finally{db.close();}
}
export function appendIntent(current:Outbox,intent:SyncIntent):Outbox{
  if(!Number.isSafeInteger(current.nextSeq)||current.nextSeq<1||current.nextSeq===Number.MAX_SAFE_INTEGER)throw Error("Local operation sequence exhausted");
  if(intent.kind==="import"&&current.legacyQueued)return current;
  return {...current,nextSeq:current.nextSeq+1,
    pending:[...current.pending,{device:current.device,seq:current.nextSeq,intent}],
    legacyQueued:current.legacyQueued||intent.kind==="import"};
}
export function acknowledgeOutbox(current:Outbox,row:SyncRow|null):Outbox{
  // A slower tab cannot replace confirmed newer state; remove only operations
  // whose exact device watermark is confirmed in the newest accepted row.
  const confirmed=current.confirmed&&(!row||current.confirmed.revision>row.revision)?current.confirmed:row;
  const ack=confirmed?.state.ackThrough[current.device]??0;
  const acknowledged=current.pending.filter(op=>op.device===current.device&&op.seq<=ack);
  return {...current,confirmed,pending:current.pending.filter(op=>op.device!==current.device||op.seq>ack),
    legacyAcknowledged:current.legacyAcknowledged||acknowledged.some(op=>op.intent.kind==="import")};
}
export function optimisticSyncView(current:Outbox,empty:SyncState){
  return replaySyncIntents(current.confirmed?.state??empty,current.pending);
}

export function replaceBlockedIntent(current:Outbox,expected:PendingIntent,replacement:SyncIntent):Outbox{
  const first=current.pending[0],ack=current.confirmed?.state.ackThrough[current.device]??0;
  if(!first||first.device!==current.device||first.seq!==ack+1||JSON.stringify(first)!==JSON.stringify(expected))throw Error("Pending change no longer matches; review latest");
  return {...current,pending:[{...first,intent:replacement},...current.pending.slice(1)]};
}
