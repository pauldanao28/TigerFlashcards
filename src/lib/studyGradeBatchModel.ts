// Standalone, unreferenced draft — NEVER enable until documented compatibility gate passes.
export const BATCH_MAX_EVENTS=50;
export const BATCH_TRIGGER_EVENTS=20;
export const BATCH_TRAILING_MS=15_000;
export const BATCH_MAX_AGE_MS=45_000;
export const BATCH_PENDING_LIMIT=5_000;
export const KNOWN_SEED_TRIES=5;
export type GradeDirection="jp_to_en"|"en_to_jp";
export type GradeDelta={kind:"grade";direction:GradeDirection;passed:boolean;reflexMs?:number};
export type KnownSeed={kind:"known_seed"};
export type GradeIntent={deckId:string;cardId:string;membershipEpoch:string;scoreEpoch:string;reviewedAt:string;action:GradeDelta|KnownSeed};
export type GradeEvent=GradeIntent&{account:string;eventId:string;deviceId:string;seq:number};
export type GradeStats={pass:number;fail:number;total:number;percent:number;[key:string]:unknown};
export type GradeScore={account:string;cardId:string;scoreEpoch:string;revision:number;scores:{jp_to_en:GradeStats;en_to_jp:GradeStats;[key:string]:unknown};reflexTotalMs:number;reflexAttempts:number;updatedAt:string|null;[key:string]:unknown};
export type GradeReceipt={eventId:string;fingerprint:string;cardId:string;outcome:"accepted"|"duplicate"|"already-reviewed"|"conflict";reason?:string};
export type GradeBatchResult={receipts:GradeReceipt[];scores:GradeScore[]};
export type GradeConflict={event:GradeEvent;reason:string};
export type GradeOutbox={account:string;deviceId:string;nextSeq:number;pending:GradeEvent[];conflicts:GradeConflict[];canonical:Record<string,GradeScore>;lease:{id:string;expiresAt:number}|null};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid=(x:string)=>typeof x==="string"&&UUID.test(x);
const integer=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const date=(x:string)=>typeof x==="string"&&Number.isFinite(Date.parse(x));
const validateStats=(s:GradeStats)=>!!s&&integer(s.pass)&&integer(s.fail)&&integer(s.total)&&s.pass<=s.total&&s.fail<=s.total&&integer(s.percent)&&s.percent<=100;
export const zeroGradeStats=():GradeStats=>({pass:0,fail:0,total:0,percent:0});
export function blankGradeScore(account:string,cardId:string,scoreEpoch:string):GradeScore{return {account,cardId,scoreEpoch,revision:0,scores:{jp_to_en:zeroGradeStats(),en_to_jp:zeroGradeStats()},reflexTotalMs:0,reflexAttempts:0,updatedAt:null};}
export function blankGradeOutbox(account:string,deviceId:string):GradeOutbox{
  if(!uuid(account)||!uuid(deviceId))throw Error("Account or device identity invalid");
  return {account,deviceId,nextSeq:1,pending:[],conflicts:[],canonical:{},lease:null};
}
export function validateGradeEvent(event:GradeEvent):boolean{
  if(!event||!uuid(event.account)||!uuid(event.eventId)||!uuid(event.deviceId)||!uuid(event.deckId)||!uuid(event.cardId)||!uuid(event.membershipEpoch)||!uuid(event.scoreEpoch)||!integer(event.seq)||event.seq<1||!date(event.reviewedAt)||!event.action)return false;
  const action=event.action;
  if(action.kind==="known_seed")return Object.keys(action).length===1;
  return action.kind==="grade"&&(action.direction==="jp_to_en"||action.direction==="en_to_jp")&&typeof action.passed==="boolean"&&
    (action.reflexMs===undefined||(action.passed&&integer(action.reflexMs)))&&Object.keys(action).every(k=>["kind","direction","passed","reflexMs"].includes(k));
}
// Canonical payload identity for reference fixtures: server contract should use
// canonical persisted fields or a reviewed cryptographic fingerprint, not this
// untrusted string as authorization.
export function gradeFingerprint(event:GradeEvent):string{
  if(!validateGradeEvent(event))throw Error("Invalid grade payload");
  const action=event.action;
  return JSON.stringify([event.account,event.eventId,event.deviceId,event.seq,event.deckId,event.cardId,event.membershipEpoch,event.scoreEpoch,event.reviewedAt,action.kind,
    ...(action.kind==="grade"?[action.direction,action.passed,action.reflexMs??null]:[])]);
}
export function appendGrade(state:GradeOutbox,intent:GradeIntent,eventId:string,baseline:GradeScore):{state:GradeOutbox;event:GradeEvent}{
  if(state.pending.length+state.conflicts.length>=BATCH_PENDING_LIMIT)throw Error("Study queue full — sync or resolve pending data before advancing");
  if(!integer(state.nextSeq)||state.nextSeq<1||state.nextSeq===Number.MAX_SAFE_INTEGER)throw Error("Grade sequence exhausted");
  const event:GradeEvent={account:state.account,deviceId:state.deviceId,seq:state.nextSeq,eventId,deckId:intent.deckId,cardId:intent.cardId,membershipEpoch:intent.membershipEpoch,scoreEpoch:intent.scoreEpoch,reviewedAt:intent.reviewedAt,action:structuredClone(intent.action)};
  if(!validateGradeEvent(event)||state.pending.some(x=>x.eventId===eventId)||state.conflicts.some(x=>x.event.eventId===eventId))throw Error("Invalid or reused grade event identity");
  if(!validateGradeScore(baseline)||baseline.account!==state.account||baseline.cardId!==intent.cardId||baseline.scoreEpoch!==intent.scoreEpoch)throw Error("Exact pre-grade baseline required");
  const pendingForCard=state.pending.some(e=>e.cardId===intent.cardId),old=state.canonical[intent.cardId];
  if(pendingForCard&&(!old||old.scoreEpoch!==baseline.scoreEpoch))throw Error("Pending grades have no matching durable baseline");
  if(state.conflicts.some(c=>c.event.cardId===intent.cardId))throw Error("Review existing card sync conflict before advancing");
  const confirmed=pendingForCard?old:old&&old.scoreEpoch===baseline.scoreEpoch&&old.revision>=baseline.revision?old:baseline;
  return {state:{...state,nextSeq:state.nextSeq+1,pending:[...state.pending,event],canonical:{...state.canonical,[intent.cardId]:structuredClone(confirmed)}},event};
}
export function validateGradeScore(score:GradeScore):boolean{
  return !!score&&uuid(score.account)&&uuid(score.cardId)&&uuid(score.scoreEpoch)&&integer(score.revision)&&!!score.scores&&validateStats(score.scores.jp_to_en)&&validateStats(score.scores.en_to_jp)&&integer(score.reflexTotalMs)&&integer(score.reflexAttempts)&&(score.updatedAt===null||date(score.updatedAt));
}
// Same deltas as current StudyView: not a replacement, a synthetic reference.
// Preserve the untouched direction, priority and unrelated metadata. Do not
// normalize historical score inconsistencies, fabricate reviews or reset fields.
export function applyGradeDelta(score:GradeScore,event:GradeEvent):{score:GradeScore;outcome:"accepted"|"already-reviewed";review:boolean}{
  if(!validateGradeScore(score)||!validateGradeEvent(event)||score.account!==event.account||score.cardId!==event.cardId||score.scoreEpoch!==event.scoreEpoch)throw Error("Grade score identity or baseline invalid");
  const action=event.action;
  if(action.kind==="known_seed"&&(score.scores.jp_to_en.total>0||score.scores.en_to_jp.total>0))return {score,outcome:"already-reviewed",review:false};
  let next:GradeScore={...score,revision:score.revision+1,updatedAt:!score.updatedAt||Date.parse(event.reviewedAt)>Date.parse(score.updatedAt)?event.reviewedAt:score.updatedAt};
  if(action.kind==="known_seed"){
    const seed=(previous:GradeStats):GradeStats=>({...previous,pass:KNOWN_SEED_TRIES,fail:0,total:KNOWN_SEED_TRIES,percent:100});
    next={...next,scores:{...score.scores,jp_to_en:seed(score.scores.jp_to_en),en_to_jp:seed(score.scores.en_to_jp)}};
  }else{
    const old=score.scores[action.direction],pass=old.pass+(action.passed?1:0),fail=old.fail+(action.passed?0:1),total=old.total+1;
    next={...next,scores:{...score.scores,[action.direction]:{...old,pass,fail,total,percent:Math.round(pass/total*100)}},
      reflexTotalMs:score.reflexTotalMs+(action.reflexMs??0),reflexAttempts:score.reflexAttempts+(action.reflexMs===undefined?0:1)};
  }
  if(!validateGradeScore(next))throw Error("Grade score delta exceeds safe baseline limits");
  return {score:next,outcome:"accepted",review:action.kind==="grade"};
}
export const pendingBatch=(state:GradeOutbox)=>[...state.pending].sort((a,b)=>a.seq-b.seq).slice(0,BATCH_MAX_EVENTS);
export function shouldFlushGrades(state:GradeOutbox,now:number,online:boolean,trigger:"timer"|"manual"|"exit"|"reconnect"|"tenth-pass"="timer"):boolean{
  if(!online||!state.pending.length||!Number.isFinite(now))return false;
  if(trigger!=="timer"||state.pending.length>=BATCH_TRIGGER_EVENTS)return true;
  const times=state.pending.map(e=>Date.parse(e.reviewedAt));
  return now-Math.min(...times)>=BATCH_MAX_AGE_MS||now-Math.max(...times)>=BATCH_TRAILING_MS;
}
export function overlayGradeScore(baseline:GradeScore,state:GradeOutbox):GradeScore{
  if(baseline.account!==state.account)throw Error("Account mismatch");
  const known=state.canonical[baseline.cardId];
  // Never accept a delayed pre-settlement read over newer canonical revision.
  const pending=state.pending.filter(e=>e.cardId===baseline.cardId).sort((a,b)=>a.seq-b.seq);
  if(pending.length&&!known)throw Error("Pending grades lack frozen baseline");
  // An absolute read after a lost response may already include an unacknowledged
  // grade. Do not adopt ANY fresh baseline while that card has pending deltas.
  let score=pending.length?known:known&&known.scoreEpoch===baseline.scoreEpoch&&known.revision>=baseline.revision?known:baseline;
  const verifiedRevision=score.revision;
  for(const event of pending)score=applyGradeDelta(score,event).score;
  return {...score,revision:verifiedRevision};
}
export function settleGradeBatch(state:GradeOutbox,sent:GradeEvent[],result:GradeBatchResult):GradeOutbox{
  if(!Array.isArray(result.receipts)||!Array.isArray(result.scores)||sent.length<1||sent.length>BATCH_MAX_EVENTS||sent.some(e=>e.account!==state.account))throw Error("Invalid batch response scope");
  const sentBy=new Map(sent.map(e=>[e.eventId,e])),seen=new Set<string>(),scores=new Map<string,GradeScore>();
  if(sentBy.size!==sent.length)throw Error("Duplicate sent event");
  for(const score of result.scores){if(!validateGradeScore(score)||score.account!==state.account||![...sentBy.values()].some(e=>e.cardId===score.cardId)||scores.has(score.cardId))throw Error("Invalid canonical score");scores.set(score.cardId,score);}
  const acknowledged=new Set<string>(),conflicts:GradeConflict[]=[];
  for(const receipt of result.receipts){
    const event=sentBy.get(receipt.eventId);
    if(!event||seen.has(receipt.eventId)||receipt.cardId!==event.cardId||receipt.fingerprint!==gradeFingerprint(event))throw Error("Receipt identity mismatch; keep entire pending batch");
    seen.add(receipt.eventId);
    const live=state.pending.find(e=>e.eventId===receipt.eventId);
    if(live&&gradeFingerprint(live)!==receipt.fingerprint)throw Error("Pending grade identity changed");
    if(receipt.outcome==="conflict"){
      if(live)conflicts.push({event:live,reason:receipt.reason||"Grade could not be applied"});
    }else if(receipt.outcome==="accepted"||receipt.outcome==="duplicate"||receipt.outcome==="already-reviewed"){
      if(!scores.has(event.cardId)||scores.get(event.cardId)?.scoreEpoch!==event.scoreEpoch)throw Error("Missing or changed canonical score for acknowledgement");
    }else throw Error("Unknown receipt outcome");
    acknowledged.add(receipt.eventId);
  }
  if(seen.size!==sent.length)throw Error("Incomplete batch response; keep exact UUIDs for replay");
  const canonical={...state.canonical};
  for(const [id,score] of scores){const before=canonical[id];if(!before||score.scoreEpoch!==before.scoreEpoch||score.revision>before.revision)canonical[id]=score;else if(score.revision===before.revision&&JSON.stringify(score)!==JSON.stringify(before))throw Error("Inconsistent canonical revision");}
  return {...state,pending:state.pending.filter(e=>!acknowledged.has(e.eventId)),conflicts:[...state.conflicts,...conflicts],canonical};
}

export const GRADE_LEASE_MS=30_000;
export function acquireGradeLease(state:GradeOutbox,id:string,now:number):GradeOutbox{
  if(!uuid(id)||!Number.isFinite(now))throw Error("Invalid flush lease");
  if(state.lease&&state.lease.expiresAt>now)return state;
  return {...state,lease:{id,expiresAt:now+GRADE_LEASE_MS}};
}
export function releaseGradeLease(state:GradeOutbox,id:string):GradeOutbox{return state.lease?.id===id?{...state,lease:null}:state;}
export function settleLeasedGradeBatch(state:GradeOutbox,leaseId:string,sent:GradeEvent[],result:GradeBatchResult):GradeOutbox{
  if(state.lease?.id!==leaseId)return state; // revoked or stale tab response, replay same UUIDs
  return releaseGradeLease(settleGradeBatch(state,sent,result),leaseId);
}
