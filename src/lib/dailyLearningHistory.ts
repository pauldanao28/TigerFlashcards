// Display only recorded aggregate facts. Never infer net mastery changes from logs.
export const HISTORY_SKILLS = ["vocabulary","grammar","reading","listening","speaking"] as const;
export type HistorySkill = typeof HISTORY_SKILLS[number];
export type HistoryCounts = Record<HistorySkill,number>;
export type DailyRead<T> = {status:"loading"|"error"} | {status:"ready";data:T};
export type DailyRows = Record<string,number>;
// Count-only receipts shipped partway through Dec 30; older skill coverage is unknown.
export const FIRST_FULL_SKILL_DAY = "2026-12-31";
export function historyDays(today:string):string[] {
  const anchor = Date.parse(today+"T00:00:00Z");
  return Array.from({length:14},(_,i)=>new Date(anchor-i*86400000).toISOString().slice(0,10));
}
export function shiftHistoryDay(days:readonly string[],day:string,step:-1|1):string {
  const i=days.indexOf(day);
  return days[Math.max(0,Math.min(days.length-1,(i<0?0:i)+step))];
}
export function parseDailyRows(rows:unknown,dateKey:"study_date"|"mastery_date",days:readonly string[]):DailyRows {
  if(!Array.isArray(rows))throw Error("Invalid history rows");
  const result:DailyRows={};
  for(const row of rows){
    const day=row?.[dateKey],n=row?.count;
    if(typeof day!=="string"||!days.includes(day)||!Number.isSafeInteger(n)||n<0||Object.hasOwn(result,day))throw Error("Invalid daily aggregate");
    result[day]=n;
  }
  return result;
}
export function parseSkillHistory(row:unknown):HistoryCounts {
  if(!row||typeof row!=="object")throw Error("Invalid skill summary");
  const counts=row as HistoryCounts;
  if(HISTORY_SKILLS.some(k=>!Number.isSafeInteger(counts[k])||counts[k]<0))throw Error("Invalid skill count");
  return Object.fromEntries(HISTORY_SKILLS.map(k=>[k,counts[k]])) as HistoryCounts;
}
export function dailyRecorded(read:DailyRead<DailyRows>,day:string):number|null {
  return read.status==="ready"&&Object.hasOwn(read.data,day)?read.data[day]:null;
}
