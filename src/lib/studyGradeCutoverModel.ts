// Inactive cutover reference only. No live imports, storage writes or network.
// The real server must own the account gate, proof validation, lock and epochs.
export type LegacyQueue = { key:string; raw:string|null; status:'empty'|'pending'|'invalid'|'unavailable'; count:number|null };
export type LegacySnapshot = { account:string; deviceId:string; score:LegacyQueue; review:LegacyQueue };
type StorageRead = Pick<Storage,'getItem'>;
const nonempty=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const timestamp=(v:unknown)=>nonempty(v)&&Number.isFinite(Date.parse(v));
const uuid=(v:unknown)=>nonempty(v)&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function readExact(storage:StorageRead,key:string,valid:(row:unknown)=>boolean):LegacyQueue {
  let raw:string|null;
  try {raw=storage.getItem(key);} catch {return {key,raw:null,status:'unavailable',count:null};}
  if(raw===null)return {key,raw:null,status:'empty',count:0};
  try {
    const rows:unknown=JSON.parse(raw);
    if(!Array.isArray(rows)||!rows.every(valid))return {key,raw,status:'invalid',count:null};
    return {key,raw,status:rows.length?'pending':'empty',count:rows.length};
  } catch {return {key,raw,status:'invalid',count:null};}
}
// Read the exact current per-owner legacy keys; never use the existing
// fail-open readScoreQueue/readReviewQueue for a cutover proof.
export function captureLegacyQueues(storage:StorageRead,account:string,deviceId:string):LegacySnapshot {
  if(!uuid(account)||!nonempty(deviceId))throw Error('Legacy queue owner/device identity required');
  return {account,deviceId,
    score:readExact(storage,'flashkado_offline_score_queue_'+account,row=>object(row)&&nonempty(row.id)&&object(row.payload)&&row.payload.user_id===account&&uuid(row.payload.card_id)&&object(row.payload.scores_json)&&timestamp(row.payload.updated_at)),
    review:readExact(storage,'flashkado_review_event_queue_'+account,row=>object(row)&&uuid(row.id)&&uuid(row.cardId)&&(row.direction==='jp_to_en'||row.direction==='en_to_jp')&&typeof row.passed==='boolean'&&timestamp(row.reviewedAt))};
}
export const bothLegacyQueuesEmpty=(s:LegacySnapshot)=>s.score.status==='empty'&&s.score.count===0&&s.review.status==='empty'&&s.review.count===0;
export type LegacyBackup = { account:string; deviceId:string; capturedAt:string; score:{key:string;raw:string|null}; review:{key:string;raw:string|null} };
// Caller must persist this exact immutable record durably and verify readback.
// No conversion/clear/replay and do not send raw contents to telemetry or HQ.
export function legacyBackup(snapshot:LegacySnapshot,capturedAt:string):LegacyBackup {
  if(snapshot.score.status==='unavailable'||snapshot.review.status==='unavailable'||!timestamp(capturedAt))throw Error('Cannot back up unreadable legacy queues');
  return {account:snapshot.account,deviceId:snapshot.deviceId,capturedAt,score:{key:snapshot.score.key,raw:snapshot.score.raw},review:{key:snapshot.review.key,raw:snapshot.review.raw}};
}

export type CutoverMode='legacy'|'frozen'|'batch'|'paused';
export type CutoverGate={account:string;mode:CutoverMode;epoch:string;legacyRevision:number;boundaryRevision:string|null;proofId:string|null};
export type LegacyOperation='score-dml'|'review-rpc'|'queued-review-rpc'|'membership-dml'|'privileged';
export type DrainProof={
  account:string;deviceId:string;legacyRevision:number;backupId:string;
  scoreProofId:string;reviewProofId:string;
  after:LegacySnapshot;oldWritersStopped:boolean;noInFlight:boolean
};
export type FreezeRequest={
  account:string;epoch:string;legacyRevision:number;boundaryRevision:string;proofId:string;
  knownDevices:string[];inventoryVerified:boolean;proofs:DrainProof[];
};
// Test/reference injectable authority only: a local report or boolean from a
// client is not a trusted server proof. Actual owner-reviewed attestation is a
// separate implementation and approval gate, not fabricated by this model.
export function validateFreezeRequest(gate:CutoverGate,request:FreezeRequest,verified:(proof:DrainProof)=>boolean){
  if(gate.mode!=='legacy'||request.account!==gate.account||request.epoch!==gate.epoch||request.legacyRevision!==gate.legacyRevision)throw Error('Legacy gate changed; reverify all old work');
  if(!request.inventoryVerified||!nonempty(request.boundaryRevision)||!nonempty(request.proofId)||!request.knownDevices.length||new Set(request.knownDevices).size!==request.knownDevices.length)throw Error('Complete verified legacy device inventory required');
  const ids=new Set(request.knownDevices);
  if(request.proofs.length!==ids.size||new Set(request.proofs.map(p=>p.deviceId)).size!==ids.size)throw Error('Both queues require proof on each exact legacy device');
  for(const p of request.proofs){
    if(p.account!==gate.account||!ids.has(p.deviceId)||p.legacyRevision!==gate.legacyRevision||!p.oldWritersStopped||!p.noInFlight||
      p.after.account!==gate.account||p.after.deviceId!==p.deviceId||!bothLegacyQueuesEmpty(p.after)||
      !nonempty(p.backupId)||!nonempty(p.scoreProofId)||!nonempty(p.reviewProofId)||!verified(p))throw Error('Legacy device not reconciled; retain both queues and stop');
  }
  return {...gate,mode:'frozen' as const,boundaryRevision:request.boundaryRevision,proofId:request.proofId};
}

// Model the shared per-account server transaction lock *before* either old
// writer or activation. This serial in-memory reference is not PostgreSQL
// concurrency proof, and no real server/client calls it.
export function createCutoverReference(){
  const gates=new Map<string,CutoverGate>(),tails=new Map<string,Promise<void>>();
  const lock=async<T>(account:string,fn:()=>Promise<T>|T):Promise<T>=>{
    const previous=tails.get(account)??Promise.resolve();
    let done!:()=>void;const next=new Promise<void>(resolve=>{done=resolve;});
    tails.set(account,next);
    await previous;
    try{return await fn();}finally{done();if(tails.get(account)===next)tails.delete(account);}
  };
  const gate=(account:string)=>{const g=gates.get(account);if(!g)throw Error('No trusted cutover preparation record');return g;};
  const prepare=async(account:string,epoch:string)=>lock(account,()=>{
    if(!uuid(account)||!uuid(epoch)||gates.has(account))throw Error('Invalid or existing cutover preparation');
    gates.set(account,{account,epoch,mode:'legacy',legacyRevision:0,boundaryRevision:null,proofId:null});
  });
  const inspect=(account:string)=>structuredClone(gate(account));
  const legacyWrite=async<T>(actor:string,account:string,operation:LegacyOperation,write:()=>Promise<T>|T)=>lock(account,async()=>{
    if(actor!==account)throw Error('Cross-account legacy operation');
    if(!(['score-dml','review-rpc','queued-review-rpc','membership-dml','privileged'] as string[]).includes(operation))throw Error('Unclassified writer denied');
    const current=gate(account);
    if(current.mode!=='legacy')throw Error('Legacy Study writer held; retain exact local payload and reconcile');
    if(current.legacyRevision>=Number.MAX_SAFE_INTEGER)throw Error('Legacy revision exhausted; keep legacy data');
    const result=await write();
    // A mutation admitted before a freeze invalidates all earlier drain proof.
    gates.set(account,{...current,legacyRevision:current.legacyRevision+1});
    return result;
  });
  const freeze=async(request:FreezeRequest,verified:(proof:DrainProof)=>boolean)=>lock(request.account,()=>{
    const next=validateFreezeRequest(gate(request.account),request,verified);gates.set(request.account,next);return structuredClone(next);
  });
  const activate=async(account:string,epoch:string,proofId:string,boundaryRevision:string,approved:(gate:CutoverGate)=>boolean)=>lock(account,()=>{
    const current=gate(account);
    if(current.mode!=='frozen'||current.epoch!==epoch||current.proofId!==proofId||current.boundaryRevision!==boundaryRevision||!approved(structuredClone(current)))throw Error('Exact frozen baseline and authorization required');
    gates.set(account,{...current,mode:'batch'});
  });
  const batchWrite=async<T>(actor:string,account:string,epoch:string,write:()=>Promise<T>|T)=>lock(account,async()=>{
    const current=gate(account);
    if(actor!==account||current.mode!=='batch'||current.epoch!==epoch)throw Error('New Study writer disabled or stale epoch');
    return await write();
  });
  const pause=async(account:string,epoch:string)=>lock(account,()=>{
    const current=gate(account);if(current.mode!=='batch'||current.epoch!==epoch)throw Error('Pause exact batch epoch only');
    gates.set(account,{...current,mode:'paused'});
  });
  // No downgrade from frozen/batch/paused to legacy. Recovery is forward-only
  // with exact existing receipts/epochs/outboxes retained.
  const resume=async(account:string,epoch:string,approved:(gate:CutoverGate)=>boolean)=>lock(account,()=>{
    const current=gate(account);if(current.mode!=='paused'||current.epoch!==epoch||!approved(structuredClone(current)))throw Error('Exact approved resume required');
    gates.set(account,{...current,mode:'batch'});
  });
  return {prepare,inspect,legacyWrite,freeze,activate,batchWrite,pause,resume};
}
