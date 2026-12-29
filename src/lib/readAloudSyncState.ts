import { parseReadAloudSession, validTarget, type ReadAloudSession } from "./readAloudSession";

export const READ_ALOUD_SYNC_MAX_BYTES=256*1024;
export type Practice={epoch:string;level:string;minutes:number;target:number;completed:number;understood:boolean;passage:ReadAloudSession["passage"];label:string};
export type SyncState={version:1;active:string|null;shelf:string[];passages:Record<string,Practice>;tombstones:Record<string,string>;ackThrough:Record<string,number>};
export type Observed={id:string;epoch:string;completed:number;target:number;understood:boolean;saved:boolean};
export type LegacyOverlapChoice={expected:Observed;level:string;minutes:number;label:string;choice:"local"|"cloud"};
export type LegacyResolution={expected:Observed|null;active:"local"|"cloud";reviewedRevision:number|null;overlaps:Record<string,LegacyOverlapChoice>};
type ReviewRemove={kind:"remove";observed:Observed;tombstone:string;nextEpoch:string};
type BasicSyncIntent=
  | {kind:"repeat";id:string;epoch:string;ordinal?:number}
  | {kind:"understood";id:string;epoch:string}
  | {kind:"target";id:string;epoch:string;target:number}
  | {kind:"save";id:string;epoch:string;label:string;observedTombstone:string|null;practice?:Practice}
  | ReviewRemove
  | {kind:"switch";expected:Observed|null;id:string;epoch:string}
  | {kind:"stop";expected:Observed}
  | {kind:"new";expected:Observed|null;id:string;practice:Practice}
  | {kind:"restart";observed:Observed;nextEpoch:string}
  | {kind:"import";state:SyncState;resolution?:LegacyResolution}
  | {kind:"discard"};
export type SyncIntent=BasicSyncIntent|{kind:"review";removals:ReviewRemove[];action:BasicSyncIntent};
export type PendingIntent={device:string;seq:number;intent:SyncIntent};
export const emptySyncState=():SyncState=>({version:1,active:null,shelf:[],passages:{},tombstones:{},ackThrough:{}});
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const idOk=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const tokenOk=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9-]{36}$/.test(v)&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
export const syncBytes=(s:unknown)=>new TextEncoder().encode(JSON.stringify(s)).byteLength;
export async function passageId(passage:ReadAloudSession["passage"]):Promise<string>{
  const canonical=parseReadAloudSession(JSON.stringify({version:1,level:"N5",minutes:1,target:1,completed:0,understood:false,passage}));
  if(!canonical)throw Error("Invalid Read Aloud passage");
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(canonical.passage)))),x=>x.toString(16).padStart(2,"0")).join("");
}
function validatePractice(value:unknown):Practice|null{
  if(!obj(value)||Object.keys(value).some(k=>!["epoch","level","minutes","target","completed","understood","passage","label"].includes(k))||!tokenOk(value.epoch)||typeof value.label!=="string"||!value.label.trim()||value.label.length>160)return null;
  if(!obj(value.passage)||Object.keys(value.passage).some(k=>!["text","meaning","vocabulary","questions"].includes(k))||!Array.isArray(value.passage.vocabulary)||!value.passage.vocabulary.every(v=>obj(v)&&Object.keys(v).every(k=>["word","reading","meaning"].includes(k)))||!Array.isArray(value.passage.questions)||!value.passage.questions.every(q=>obj(q)&&Object.keys(q).every(k=>["question","answer"].includes(k))))return null;
  const session=parseReadAloudSession(JSON.stringify({version:1,level:value.level,minutes:value.minutes,target:value.target,completed:value.completed,understood:value.understood,passage:value.passage}));
  if(!session)return null;
  const {version:_,...fields}=session;
  return {...fields,epoch:value.epoch,label:value.label};
}
// Validate before accepting a cloud snapshot. Unknown fields/schema or malformed
// content remain an error rather than a reason to initialize/overwrite.
export async function parseSyncState(value:unknown):Promise<SyncState|null>{
  try{
    if(!obj(value)||Object.keys(value).some(k=>!["version","active","shelf","passages","tombstones","ackThrough"].includes(k))||value.version!==1||syncBytes(value)>READ_ALOUD_SYNC_MAX_BYTES||!Array.isArray(value.shelf)||value.shelf.length>5||!obj(value.passages)||!obj(value.tombstones)||!obj(value.ackThrough))return null;
    if(value.active!==null&&!idOk(value.active))return null;
    if(!value.shelf.every(idOk)||new Set(value.shelf).size!==value.shelf.length)return null;
    const ids=new Set([...value.shelf,...(value.active?[value.active]:[])]);
    if(Object.keys(value.passages).length!==ids.size||ids.size>6)return null;
    const passages:Record<string,Practice>={};
    for(const id of ids){const p=validatePractice(value.passages[id]);if(!p||await passageId(p.passage)!==id)return null;passages[id]=p;}
    const tombstones:Record<string,string>={};
    for(const [id,token] of Object.entries(value.tombstones)){if(!idOk(id)||!tokenOk(token))return null;tombstones[id]=token;}
    const ackThrough:Record<string,number>={};
    for(const [device,seq] of Object.entries(value.ackThrough)){if(!tokenOk(device)||!positive(seq))return null;ackThrough[device]=seq;}
    return {version:1,active:value.active,shelf:[...value.shelf],passages,tombstones,ackThrough};
  }catch{return null;}
}
export function observe(s:SyncState,id=s.active):Observed|null{
  if(!id||!s.passages[id])return null;
  const {epoch,completed,target,understood}=s.passages[id];
  return {id,epoch,completed,target,understood,saved:s.shelf.includes(id)};
}
const equalObserved=(a:Observed|null,b:Observed|null)=>JSON.stringify(a)===JSON.stringify(b);
function prune(s:SyncState){for(const id of Object.keys(s.passages))if(id!==s.active&&!s.shelf.includes(id))delete s.passages[id];}
// Legacy sessions have no authoritative practice epoch. Even an equal count
// may describe a reset on another device. Do not merge differing epochs or
// progress; require an explicit choice for each overlapping passage.
export function legacyOverlapIds(cloud:SyncState,legacy:SyncState):string[]{
  return [...new Set([...legacy.shelf,...(legacy.active?[legacy.active]:[])])].filter(id=>{
    const a=cloud.passages[id],b=legacy.passages[id];
    return !!a&&!!b&&(a.epoch!==b.epoch||a.completed!==b.completed||a.target!==b.target||a.understood!==b.understood||a.level!==b.level||a.minutes!==b.minutes||a.label!==b.label);
  });
}
export function observedLegacyChoice(s:SyncState,id:string,choice:"local"|"cloud"):LegacyOverlapChoice|null{
  const expected=observe(s,id),p=s.passages[id];
  return expected&&p?{expected,level:p.level,minutes:p.minutes,label:p.label,choice}:null;
}
function matchesLegacyChoice(s:SyncState,id:string,choice:LegacyOverlapChoice|undefined){
  const p=s.passages[id];
  return !!choice&&!!p&&(choice.choice==="local"||choice.choice==="cloud")&&equalObserved(observe(s,id),choice.expected)&&p.level===choice.level&&p.minutes===choice.minutes&&p.label===choice.label;
}
export function applyIntent(current:SyncState,intent:SyncIntent,baseRevision:number|null=null):{state:SyncState;conflict:string|null}{
  const s:SyncState=structuredClone(current);
  const conflict=(why:string)=>({state:current,conflict:why});
  const sameEpoch=(id:string,epoch:string)=>s.passages[id]?.epoch===epoch;
  const activate=(id:string|null)=>{s.active=id;prune(s);};
  switch(intent.kind){
    case "discard":break;
    case "review":{
      if(intent.removals.length>5)return conflict("Invalid removal review");
      let reviewed=current;
      for(const removal of intent.removals){const r=applyIntent(reviewed,removal,baseRevision);if(r.conflict)return conflict(r.conflict);reviewed=r.state;}
      const r=applyIntent(reviewed,intent.action,baseRevision);return r.conflict?conflict(r.conflict):r;
    }
    case "repeat":case "understood":case "target":{
      if(!sameEpoch(intent.id,intent.epoch))return conflict("Practice changed or was removed");
      const p=s.passages[intent.id];
      if(intent.kind==="repeat"){
        if(!p.understood)return conflict("Understand the passage first");
        // New clients submit the exact observed next ordinal. Two devices that
        // complete the same observed unit replay as one, never as two increments.
        // Existing stored pre-upgrade intents retain their original semantics.
        if(intent.ordinal!==undefined){
          if(!positive(intent.ordinal)||intent.ordinal>10)return conflict("Invalid repeat ordinal");
          if(intent.ordinal>p.completed){
            if(intent.ordinal!==p.completed+1||intent.ordinal>p.target)return conflict("Repeat progress changed");
            p.completed=intent.ordinal;
          }
        }else p.completed=Math.min(p.target,p.completed+1);
      }
      else if(intent.kind==="understood")p.understood=true;
      else {if(!validTarget(intent.target)||intent.target<p.completed)return conflict("Target is below current progress");p.target=intent.target;}
      break;
    }
    case "save":{
      if((s.tombstones[intent.id]??null)!==intent.observedTombstone)return conflict("Passage was removed on another device");
      if(!s.shelf.includes(intent.id)&&s.shelf.length>=5)return conflict("Shelf is full; choose a passage to remove");
      if(!s.passages[intent.id]&&intent.practice&&intent.practice.epoch===intent.epoch&&validatePractice(intent.practice))s.passages[intent.id]=intent.practice;
      if(!sameEpoch(intent.id,intent.epoch))return conflict("Passage changed or was removed");
      s.shelf=[intent.id,...s.shelf.filter(id=>id!==intent.id)];
      if(intent.label.trim()&&intent.label.length<=160)s.passages[intent.id].label=intent.label;
      break;
    }
    case "remove":{
      const {id}=intent.observed;
      if(!s.shelf.includes(id)||!equalObserved(observe(s,id),intent.observed)||!tokenOk(intent.tombstone)||!tokenOk(intent.nextEpoch)||intent.nextEpoch===intent.observed.epoch)return conflict("Passage changed since removal confirmation");
      s.shelf=s.shelf.filter(v=>v!==id);s.tombstones[id]=intent.tombstone;
      // Keep the current unsaved draft, but fence all prior-epoch intents.
      if(s.active===id)s.passages[id].epoch=intent.nextEpoch;
      prune(s);break;
    }
    case "switch":
      if(!equalObserved(observe(s),intent.expected)||!s.shelf.includes(intent.id)||!sameEpoch(intent.id,intent.epoch))return conflict("Current or requested passage changed");
      activate(intent.id);break;
    case "stop":
      if(!equalObserved(observe(s),intent.expected))return conflict("Current passage changed");
      activate(null);break;
    case "new":
      if(!equalObserved(observe(s),intent.expected)||!idOk(intent.id)||!validatePractice(intent.practice))return conflict("Current passage changed or new draft is invalid");
      if(s.passages[intent.id]||s.tombstones[intent.id])return conflict("Passage already exists or was removed");
      s.passages[intent.id]=intent.practice;activate(intent.id);break;
    case "restart":{
      const p=s.passages[intent.observed.id];
      if(!p||!equalObserved(observe(s,intent.observed.id),intent.observed)||p.completed!==p.target||!tokenOk(intent.nextEpoch)||intent.nextEpoch===p.epoch)return conflict("Practice changed since restart confirmation");
      p.epoch=intent.nextEpoch;p.completed=0;break;
    }
    case "import":{
      const incoming=intent.state,overlaps=legacyOverlapIds(s,incoming);
      const competing=!!s.active&&!!incoming.active&&s.active!==incoming.active;
      const reviewed=intent.resolution;
      if(reviewed&&reviewed.reviewedRevision!==baseRevision)return conflict("Account changed after legacy review; review the latest version");
      if(competing&&(!reviewed||!equalObserved(observe(s),reviewed.expected)))return conflict("Different active drafts; review before importing");
      if(overlaps.some(id=>!matchesLegacyChoice(s,id,reviewed?.overlaps?.[id])))return conflict("Local and account practice progress or epoch differ; review each passage");
      for(const id of new Set([...incoming.shelf,...(incoming.active?[incoming.active]:[])])){
        if(s.tombstones[id])return conflict("Legacy passage was removed on another device");
        // Selecting local explicitly replaces the exact reviewed account
        // practice, including its epoch; selecting cloud never revives old counts.
        if(!s.passages[id]||reviewed?.overlaps?.[id]?.choice==="local")s.passages[id]=structuredClone(incoming.passages[id]);
      }
      for(const id of incoming.shelf)if(!s.shelf.includes(id)){if(s.shelf.length>=5)return conflict("Shelf is full; review local backup");s.shelf.push(id);}
      if(!s.active||competing&&reviewed?.active==="local")s.active=incoming.active;
      prune(s);break;
    }
    default:return conflict("Unknown local Read Aloud operation");
  }
  return syncBytes(s)>READ_ALOUD_SYNC_MAX_BYTES?conflict("Sync payload is too large; local work retained"):{state:s,conflict:null};
}
// Advance only contiguous accepted intents; duplicates are already acknowledged.
export function replaySyncIntents(initial:SyncState,queue:PendingIntent[],baseRevision:number|null=null):{state:SyncState;accepted:number;conflict:string|null}{
  let state=initial,accepted=0;
  for(const op of queue){
    if(!tokenOk(op.device)||!positive(op.seq))return {state,accepted,conflict:"Invalid sync operation"};
    const ack=state.ackThrough[op.device]??0;
    if(op.seq<=ack){accepted++;continue;}
    if(op.seq!==ack+1)return {state,accepted,conflict:"Missing local operation; review required"};
    const next=applyIntent(state,op.intent,baseRevision);
    if(next.conflict)return {state,accepted,conflict:next.conflict};
    const proposed={...next.state,ackThrough:{...next.state.ackThrough,[op.device]:op.seq}};
    if(syncBytes(proposed)>READ_ALOUD_SYNC_MAX_BYTES)return {state,accepted,conflict:"Sync payload is too large; local work retained"};
    state=proposed;accepted++;
  }
  return {state,accepted,conflict:null};
}
