// Count only. These source units credit exactly one primary skill.
export const COUNT_SKILLS=["vocabulary","grammar","reading","listening","speaking"] as const;
export type CountSkill=typeof COUNT_SKILLS[number];
export const COUNT_TARGETS:Record<CountSkill,number>={vocabulary:10,grammar:5,reading:5,listening:5,speaking:3};
export const COUNT_SOURCES={
 kana:"vocabulary",speed_match:"vocabulary",survival:"vocabulary",kanji_rain:"vocabulary",
 grammar_quiz:"grammar",grammar_lesson:"grammar",
 sentence_read:"reading",conversation_jp_en:"reading",reader:"reading",read_aloud_understood:"reading",
 listening_quiz:"listening",listen_pick:"listening",watch:"listening",
 conversation_en_jp:"speaking",sentence_speak:"speaking",read_aloud_repeat:"speaking",real_life:"speaking",
} as const satisfies Record<string,CountSkill>;
export type CompletionSource=keyof typeof COUNT_SOURCES;
export type CountReceipt={source:CompletionSource;unit_id:string;study_date:string};
export function countDay(ms=Date.now()){return new Date(ms+8*3600_000).toISOString().slice(0,10);}
export function countReceipt(source:CompletionSource,unitId:string,day=countDay()):CountReceipt{
 if(!Object.hasOwn(COUNT_SOURCES,source)||!unitId||unitId.length>240||/[\x00-\x1f\x7f]/.test(unitId)||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||day>countDay())throw Error("Invalid activity completion");
 return {source,unit_id:unitId,study_date:day};
}
export function countReceiptKey(row:CountReceipt){return JSON.stringify([row.source,row.unit_id]);}
export function normalizeTargets(value:unknown):Record<CountSkill,number>{
 const x=value&&typeof value==="object"?value as Record<string,unknown>:{};
 return Object.fromEntries(COUNT_SKILLS.map(k=>[k,Number.isInteger(x[k])?Math.max(0,Math.min(100,x[k] as number)):COUNT_TARGETS[k]])) as Record<CountSkill,number>;
}
export function countUnique(rows:readonly CountReceipt[],day:string){
 const result=Object.fromEntries(COUNT_SKILLS.map(k=>[k,0])) as Record<CountSkill,number>;
 const seen=new Set<string>();
 for(const row of rows){if(row.study_date!==day||!Object.hasOwn(COUNT_SOURCES,row.source))continue;const key=countReceiptKey(row);if(seen.has(key))continue;seen.add(key);result[COUNT_SOURCES[row.source]]++;}
 return result;
}
// One local durable key per immutable completion. Different tabs cannot overwrite
// each other's receipts. A replay on a later day never manufactures a new unit.
export function createCountOutbox(storage:Storage,account:string){
 const prefix="flashkado-count-v1:"+encodeURIComponent(account)+":";
 const key=(r:CountReceipt)=>prefix+encodeURIComponent(countReceiptKey(r));
 function read(raw:string|null):{receipt:CountReceipt;confirmed:boolean}|null{
  try{const v=JSON.parse(raw??"null");if(!v||typeof v.confirmed!=="boolean")return null;
   return {receipt:countReceipt(v.receipt.source,v.receipt.unit_id,v.receipt.study_date),confirmed:v.confirmed};}catch{return null;}
 }
 function list(){ const rows:{receipt:CountReceipt;confirmed:boolean}[]=[];for(let i=0;i<storage.length;i++){const k=storage.key(i);if(!k?.startsWith(prefix))continue;const row=read(storage.getItem(k));if(row&&key(row.receipt)===k)rows.push(row);}
  return rows.sort((a,b)=>a.receipt.study_date.localeCompare(b.receipt.study_date)||countReceiptKey(a.receipt).localeCompare(countReceiptKey(b.receipt))); }
 return {
  record(r:CountReceipt){const row=countReceipt(r.source,r.unit_id,r.study_date);const prior=read(storage.getItem(key(row)));if(prior)return false;
   storage.setItem(key(row),JSON.stringify({receipt:row,confirmed:false}));return true;},
  pending(){return list().filter(r=>!r.confirmed).map(r=>r.receipt);},
  day(d:string){return list().filter(r=>r.receipt.study_date===d).map(r=>r.receipt);},
  acknowledge(r:CountReceipt){const prior=read(storage.getItem(key(r)));if(!prior||prior.receipt.study_date!==r.study_date)return false;
   if(!prior.confirmed)storage.setItem(key(r),JSON.stringify({receipt:r,confirmed:true}));return true;},
  pruneConfirmed(before:string){for(const row of list())if(row.confirmed&&row.receipt.study_date<before)storage.removeItem(key(row.receipt));},
 };
}

// Stable position sections (not time practiced): user explicitly marks completion.
export function watchSectionIdentity(videoId:string,time:number){if(!/^[A-Za-z0-9_-]{11}$/.test(videoId)||!Number.isFinite(time)||time<0)return null;const index=Math.floor(time/180);return {index,key:videoId+":section:"+index};}

// Existing passage identity + practice epoch + completed ordinal is shared by
// normal full-passage repetition and Shadowing. A deliberate restart creates
// a new practice epoch; replaying audio, toggling mode or notes never does.
export function readAloudRepeatIdentity(passageId:string,epoch:string,ordinal:number){return passageId+":repeat:"+epoch+":"+ordinal;}
