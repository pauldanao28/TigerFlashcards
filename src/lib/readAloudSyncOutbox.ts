import { replaySyncIntents, type PendingIntent, type SyncIntent, type SyncState } from "./readAloudSyncState";
import type { LegacyBackup } from "./readAloudSyncLegacy";
import type { SyncRow } from "./readAloudSyncTransport";

export type Outbox={userId:string;device:string;nextSeq:number;confirmed:SyncRow|null|undefined;pending:PendingIntent[];legacyQueued:boolean;legacyAcknowledged:boolean;legacyBackup?:LegacyBackup;lastReadAt?:number;reviewBackups?:PendingIntent[]};
const DB="flashkado-read-aloud-sync-v1",STORE="accounts";
const init=(userId:string):Outbox=>({userId,device:crypto.randomUUID(),nextSeq:1,confirmed:undefined,pending:[],legacyQueued:false,legacyAcknowledged:false});
function validOutbox(v:unknown,userId:string):v is Outbox{
  if(!v||typeof v!=="object")return false;
  const x=v as Partial<Outbox>;
  if(x.userId!==userId||typeof x.device!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x.device)||!Number.isSafeInteger(x.nextSeq)||Number(x.nextSeq)<1||!Array.isArray(x.pending)||typeof x.legacyQueued!=="boolean"||typeof x.legacyAcknowledged!=="boolean")return false;
  if(x.confirmed!==null&&x.confirmed!==undefined&&(!Number.isSafeInteger(x.confirmed.revision)||x.confirmed.revision<1||x.confirmed.state?.version!==1))return false;
  const ack=x.confirmed?.state?.ackThrough?.[x.device]??0;
  if(!Number.isSafeInteger(ack)||ack<0)return false;
  return x.pending.every((op,i)=>op&&op.device===x.device&&op.seq===ack+i+1&&op.intent&&typeof op.intent.kind==="string")&&x.nextSeq===ack+x.pending.length+1;
}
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
        const current=get.result??init(userId);
        if(!validOutbox(current,userId))throw Error("Local sync data unreadable; existing backup retained");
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
  return replaySyncIntents(current.confirmed?.state??empty,current.pending,current.confirmed?.revision??null);
}

export function replaceBlockedIntent(current:Outbox,expected:PendingIntent,replacement:SyncIntent):Outbox{
  const first=current.pending[0],ack=current.confirmed?.state.ackThrough[current.device]??0;
  const reviewed=replacement.kind==="review"?replacement.action:replacement;
  if(reviewed.kind==="import"&&reviewed.resolution&&reviewed.resolution.reviewedRevision!==(current.confirmed?.revision??null))throw Error("Account changed after legacy review; review latest");
  if(!first||first.device!==current.device||first.seq!==ack+1||JSON.stringify(first)!==JSON.stringify(expected))throw Error("Pending change no longer matches; review latest");
  return {...current,reviewBackups:[...(current.reviewBackups??[]),first],pending:[{...first,intent:replacement},...current.pending.slice(1)]};
}
