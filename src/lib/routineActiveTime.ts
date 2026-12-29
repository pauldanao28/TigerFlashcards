export const ROUTINE_SKILLS = ["vocabulary","grammar","reading","listening","speaking"] as const;
export type RoutineSkill = typeof ROUTINE_SKILLS[number];
export type RoutineMode = "interactive" | "long" | "playback";
export type RoutineInterval = { start: number; end: number };
export type RoutineSession = { id: string; skill: RoutineSkill; started: number; intervals: RoutineInterval[] };
export type RoutineTotals = Record<RoutineSkill, number>;
export type RoutineClock = { mono: number; wall: number };
export const ROUTINE_CHECKPOINT_MS = 30_000;
export const ROUTINE_DIRTY_SYNC_MS = 60_000;
export const ROUTINE_IDLE_MS = 60_000;
export const ROUTINE_LONG_MS = 15 * 60_000;
const MAX_RELIABLE_GAP_MS = 5_000;
const SGT_OFFSET = 8 * 60 * 60_000;
export const blankRoutineTotals = (): RoutineTotals => ({ vocabulary:0,grammar:0,reading:0,listening:0,speaking:0 });
export function routineDay(wall: number): string {
  return new Date(wall + SGT_OFFSET).toISOString().slice(0,10);
}
export function dayBounds(day: string): [number,number] {
  const start = Date.parse(day+"T00:00:00Z") - SGT_OFFSET;
  return [start,start+86_400_000];
}
export function splitRoutineInterval(interval:RoutineInterval): {day:string;interval:RoutineInterval}[] {
  if(!Number.isFinite(interval.start)||!Number.isFinite(interval.end)||interval.end<=interval.start||interval.end-interval.start>ROUTINE_LONG_MS)return [];
  const day=routineDay(interval.start), [,limit]=dayBounds(day);
  return interval.end<=limit?[{day,interval}]:[{day,interval:{start:interval.start,end:limit}},{day:routineDay(limit),interval:{start:limit,end:interval.end}}];
}
// Each elapsed millisecond is assigned once, even across devices or skills.
// Stable earliest session start then id wins overlaps independent of upload order.
export function routineTotals(sessions:RoutineSession[],day:string):RoutineTotals {
  const [start,end]=dayBounds(day), totals=blankRoutineTotals();
  const events:{time:number; delta:1|-1; session:RoutineSession}[]=[];
  for(const session of sessions){
    if(!ROUTINE_SKILLS.includes(session.skill)||!Number.isFinite(session.started))continue;
    for(const x of session.intervals){
      const a=Math.max(start,x.start), b=Math.min(end,x.end);
      if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a)continue;
      events.push({time:a,delta:1,session},{time:b,delta:-1,session});
    }
  }
  events.sort((a,b)=>a.time-b.time||a.delta-b.delta);
  const alive=new Map<RoutineSession,number>();
  let last=start;
  for(let i=0;i<events.length;){
    const time=events[i].time;
    let winner:RoutineSession|undefined;
    for(const session of alive.keys())if(!winner||session.started<winner.started||(session.started===winner.started&&session.id<winner.id))winner=session;
    if(winner)totals[winner.skill]+=time-last;
    while(i<events.length&&events[i].time===time){const {session,delta}=events[i++];const n=(alive.get(session)??0)+delta;if(n>0)alive.set(session,n);else alive.delete(session);}
    last=time;
  }
  return totals;
}
export type RoutineActive = { skill:RoutineSkill; mode:RoutineMode; token:string; started:RoutineClock; last:RoutineClock; deadline:number; sessionId:string };
// Pure timing engine. Never recover unobserved time after long sleep, hidden
// page or clock corrections. Only active foreground interval samples count.
export function startRoutine(token:string,skill:RoutineSkill,mode:RoutineMode,now:RoutineClock,id:string):RoutineActive {
  return {token,skill,mode,started:now,last:now,deadline:now.mono+(mode==="interactive"?ROUTINE_IDLE_MS:ROUTINE_LONG_MS),sessionId:id};
}
export function sampleRoutine(active:RoutineActive, now:RoutineClock, foreground:boolean):{active:RoutineActive|null;interval?:RoutineInterval} {
  const delta=now.mono-active.last.mono, wall=now.wall-active.last.wall;
  if(!foreground||delta<0||delta>MAX_RELIABLE_GAP_MS||Math.abs(delta-wall)>1000||!Number.isFinite(delta)||!Number.isFinite(wall))return {active:null};
  const elapsed=Math.min(delta,Math.max(0,active.deadline-active.last.mono));
  const interval=elapsed>0?{start:active.last.wall,end:active.last.wall+elapsed}:undefined;
  return {active:now.mono>=active.deadline?null:{...active,last:now},interval};
}
export function touchRoutine(active:RoutineActive, now:RoutineClock):RoutineActive {
  // Long sessions need an explicit new start at the checkpoint; random taps
  // do not silently extend them.
  return active.mode==="interactive"?{...active,deadline:Math.min(now.mono+ROUTINE_IDLE_MS,active.started.mono+ROUTINE_LONG_MS)}:active;
}
export function appendRoutineInterval(session:RoutineSession,interval:RoutineInterval):RoutineSession {
  const intervals=[...session.intervals],last=intervals[intervals.length-1];
  if(last&&interval.start<=last.end&&interval.start>=last.start)intervals[intervals.length-1]={start:last.start,end:Math.max(last.end,interval.end)};
  else intervals.push(interval);
  return {...session,intervals};
}
export function routineJournalPrefix(uid:string,day:string):string {return "flashkado-routine-v2:"+encodeURIComponent(uid)+":"+day+":";}
export function validRoutineSession(value:unknown, day:string):value is RoutineSession {
  if(!value||typeof value!=="object")return false;
  const x=value as RoutineSession;
  const [start,end]=dayBounds(day);
  return typeof x.id==="string"&&x.id.length<=100&&ROUTINE_SKILLS.includes(x.skill)&&Number.isFinite(x.started)&&Array.isArray(x.intervals)&&x.intervals.length<=256&&x.intervals.every(i=>!!i&&Number.isFinite(i.start)&&Number.isFinite(i.end)&&i.start>=start&&i.end<=end&&i.end>i.start&&i.start>=x.started&&i.end-i.start<=ROUTINE_LONG_MS);
}
export function mergeRoutineSessions(...groups:RoutineSession[][]):RoutineSession[] {
  const rows=new Map<string,RoutineSession>();
  for(const group of groups)for(const row of group){
    const old=rows.get(row.id);
    if(!old)rows.set(row.id,row);
    else if(old.skill===row.skill&&old.started===row.started){
      const intervals=[...old.intervals,...row.intervals].sort((a,b)=>a.start-b.start||a.end-b.end);
      rows.set(row.id,intervals.reduce((acc,x)=>appendRoutineInterval(acc,x),{...old,intervals:[]} as RoutineSession));
    }
  }
  return [...rows.values()];
}
