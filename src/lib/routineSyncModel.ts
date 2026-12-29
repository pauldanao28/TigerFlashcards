import { ROUTINE_SKILLS, mergeRoutineSessions, validRoutineSession, blankRoutineTotals, dayBounds, routineDay, type RoutineSession, type RoutineSkill } from "./routineActiveTime";
export type RoutineMinutes=Record<RoutineSkill,number>;
export type RemoteDay={revision:number;sessions:RoutineSession[]};
export type DayRecord={account:string;day:string;confirmed:RemoteDay|null;checkedAt:number;pending:RoutineSession[]};
export type SettingsRemote={revision:number;minutes:RoutineMinutes};
export type SettingsIntent={id:string;baseRevision:number|null|undefined;minutes:RoutineMinutes};
export type SettingsRecord={account:string;confirmed:SettingsRemote|null;checkedAt:number;pending:SettingsIntent|null;conflict:boolean;legacyChecked:boolean};
export const blankDay=(account:string,day:string):DayRecord=>({account,day,confirmed:null,checkedAt:0,pending:[]});
export const blankSettings=(account:string):SettingsRecord=>({account,confirmed:null,checkedAt:0,pending:null,conflict:false,legacyChecked:false});
export const MAX_DAY_SESSIONS=512;
export const MAX_DAY_BYTES=240_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function validRoutineDayKey(day:unknown):day is string{
  if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
  const [lo]=dayBounds(day);return Number.isFinite(lo)&&routineDay(lo)===day;
}
// Mirror the new additive SQL wire constraints before touching the network.
// Do not silently sanitize corrupt local rows or drop their pending content.
export function assertRoutineWireDay(day:string,rows:unknown,now:number):asserts rows is RoutineSession[]{
  if(!validRoutineDayKey(day)||!Number.isFinite(now)||!Array.isArray(rows)||rows.length>MAX_DAY_SESSIONS)throw Error("Invalid routine day payload");
  const [lo,hi]=dayBounds(day);
  if(lo>now+5000)throw Error("Routine day is in the future");
  const seen=new Set<string>();
  for(const value of rows){
    if(!validRoutineSession(value,day)||Object.keys(value).length!==4||!UUID.test(value.id)||seen.has(value.id)||value.started<lo-900000||value.started>=hi||!value.intervals.length)throw Error("Invalid routine session identity or bounds");
    seen.add(value.id);
    let prev=lo;
    for(const i of value.intervals){
      if(Object.keys(i).length!==2||i.start<prev||i.end>value.started+901000||i.end>now+5000)throw Error("Invalid routine session interval bounds");
      prev=i.end;
    }
  }
  const serial=JSON.stringify(rows);
  // All wire text is ASCII UUIDs/known skill names. JSONB textual form adds
  // separators/spaces; conservative bound also checks the server’s byte cap.
  if(serial.length>MAX_DAY_BYTES||serial.length+(serial.match(/[:,]/g)?.length??0)>262144)throw Error("Routine day exceeds local payload limit");
}
export function assertRoutineRemoteDay(day:string,remote:unknown,now:number):asserts remote is RemoteDay|null{
  if(remote===null)return;
  if(!remote||typeof remote!=="object")throw Error("Invalid routine day response");
  const row=remote as RemoteDay;
  if(!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("Invalid routine day revision");
  assertRoutineWireDay(day,row.sessions,now);
}
export function assertRoutineDayRecord(account:string,day:string,record:unknown,now:number):asserts record is DayRecord{
  if(!record||typeof record!=="object")throw Error("Invalid routine local journal");
  const row=record as DayRecord;
  if(row.account!==account||row.day!==day||!Number.isFinite(row.checkedAt)||row.checkedAt<0)throw Error("Invalid routine local identity");
  assertRoutineRemoteDay(day,row.confirmed,now);
  assertRoutineWireDay(day,row.pending,now);
  // Detect conflict or size cap across confirmed and pending before any RPC.
  assertRoutineWireDay(day,strictRoutineUnion(day,row.confirmed?.sessions??[],row.pending),now);
}
export function normalizeMinutes(value:unknown):RoutineMinutes|null{
  if(!value||typeof value!=="object")return null;
  const out=blankRoutineTotals(),obj=value as Record<string,unknown>;
  for(const skill of ROUTINE_SKILLS){const n=obj[skill];if(typeof n!=="number"||!Number.isInteger(n)||n<0||n>60)return null;out[skill]=n;}
  return out;
}
export function equalMinutes(a:RoutineMinutes,b:RoutineMinutes):boolean{return ROUTINE_SKILLS.every(k=>a[k]===b[k]);}
function stableRows(rows:RoutineSession[]){return rows.map(r=>({id:r.id,skill:r.skill,started:r.started,intervals:r.intervals.map(i=>({start:i.start,end:i.end}))})).sort((a,b)=>a.id.localeCompare(b.id));}
export function strictRoutineUnion(day:string,...groups:RoutineSession[][]):RoutineSession[]{
  const ids=new Map<string,RoutineSession>();
  for(const group of groups)for(const r of group){
    if(!validRoutineSession(r,day)||!r.intervals.length)throw Error("Invalid routine session");
    const old=ids.get(r.id);if(old&&(old.skill!==r.skill||old.started!==r.started))throw Error("Conflicting session identity");
    ids.set(r.id,r);
  }
  const merged=stableRows(mergeRoutineSessions(...groups));
  if(merged.length>MAX_DAY_SESSIONS||JSON.stringify(merged).length>MAX_DAY_BYTES||merged.some(r=>!validRoutineSession(r,day)))throw Error("Routine day exceeds safe payload limit; local data retained");
  return merged;
}
export function sameRoutineRows(a:RoutineSession[],b:RoutineSession[]):boolean{return JSON.stringify(stableRows(a))===JSON.stringify(stableRows(b));}
export function queueRoutineDay(record:DayRecord,row:RoutineSession):DayRecord{
  const pending=strictRoutineUnion(record.day,record.pending,[row]);
  const confirmed=record.confirmed?.sessions??[];
  const remaining=pending.filter(r=>!sameRoutineRows(confirmed,strictRoutineUnion(record.day,confirmed,[r])));
  if(sameRoutineRows(remaining,record.pending))return record;
  return {...record,pending:remaining};
}
export function observeRoutineDay(record:DayRecord,remote:RemoteDay|null,now:number):DayRecord{
  if(remote&&record.confirmed&&remote.revision<record.confirmed.revision)return record;
  if(!remote&&record.confirmed)return record; // no destructive rewrite of an already observed account day
  const confirmed=remote?.sessions??[];
  const pending=record.pending.filter(r=>!sameRoutineRows(confirmed,strictRoutineUnion(record.day,confirmed,[r])));
  return {...record,confirmed:remote,checkedAt:now,pending};
}
export function queueRoutineSettings(record:SettingsRecord,minutes:RoutineMinutes,id:string):SettingsRecord{
  // Even a Save equal to the last confirmed plan is a new intent if an older
  // intent is pending: its CAS may already be in flight on this or another tab.
  if(!record.pending&&record.confirmed&&equalMinutes(record.confirmed.minutes,minutes))return record;
  const baseRevision=record.checkedAt?record.confirmed?.revision??null:undefined;
  return {...record,pending:{id,baseRevision,minutes},conflict:false};
}
export function observeRoutineSettings(record:SettingsRecord,remote:SettingsRemote|null,now:number):SettingsRecord{
  if(remote&&record.confirmed&&remote.revision<record.confirmed.revision)return record;
  if(!remote&&record.confirmed)return record;
  const pending=record.pending;
  if(!pending)return {...record,confirmed:remote,checkedAt:now,conflict:false};
  // Reading the still-current base cannot acknowledge an explicit revert while
  // the older CAS may still commit. Require a new revision to settle the intent.
  if(remote&&remote.revision!==pending.baseRevision&&equalMinutes(remote.minutes,pending.minutes))return {...record,confirmed:remote,checkedAt:now,pending:null,conflict:false};
  const revision=remote?.revision??null;
  const base=pending.baseRevision===undefined&&!remote?null:pending.baseRevision;
  return {...record,confirmed:remote,checkedAt:now,pending:{...pending,baseRevision:base},conflict:base!==revision};
}
export function resolveRoutineSettings(record:SettingsRecord,choice:"local"|"cloud",id:string):SettingsRecord{
  if(!record.conflict||!record.pending)return record;
  return choice==="cloud"?{...record,pending:null,conflict:false}:{...record,pending:{...record.pending,id,baseRevision:record.confirmed?.revision??null},conflict:false};
}
