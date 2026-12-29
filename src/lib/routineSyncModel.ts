import { ROUTINE_SKILLS, mergeRoutineSessions, validRoutineSession, blankRoutineTotals, type RoutineSession, type RoutineSkill } from "./routineActiveTime";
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
