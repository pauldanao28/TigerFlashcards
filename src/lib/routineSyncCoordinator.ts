import { ROUTINE_DIRTY_SYNC_MS, routineDay, type RoutineSession } from "./routineActiveTime";
import { assertRoutineDayRecord, assertRoutineRemoteDay, validRoutineDayKey, equalMinutes, observeRoutineDay, observeRoutineSettings, queueRoutineDay, queueRoutineSettings, resolveRoutineSettings, sameRoutineRows, strictRoutineUnion, type DayRecord, type RemoteDay, type RoutineMinutes, type SettingsRecord, type SettingsRemote } from "./routineSyncModel";
const TTL=180_000;
export type RoutineSyncApi={
  readDay(day:string):Promise<RemoteDay|null>;
  writeDay(day:string,expected:number|null,sessions:RoutineSession[]):Promise<RemoteDay|null>;
  readSettings():Promise<SettingsRemote|null>;
  writeSettings(expected:number|null,minutes:RoutineMinutes):Promise<SettingsRemote|null>;
};
export type RoutineSyncLocal={
 day(day:string,fn:(current:DayRecord)=>DayRecord):Promise<DayRecord>;
 days():Promise<DayRecord[]>;
 settings(fn:(current:SettingsRecord)=>SettingsRecord):Promise<SettingsRecord>;
};
type Options={account:string;api:RoutineSyncApi;local:RoutineSyncLocal;online:()=>boolean;isCurrent:()=>boolean;now:()=>number;id:()=>string;onDay:(record:DayRecord)=>void;onSettings:(record:SettingsRecord)=>void;onDayIssue?:(day:string,reason:string)=>void;onStatus:(status:"local"|"syncing"|"synced"|"offline"|"error")=>void};
export function createRoutineSyncCoordinator(o:Options){
  let flight:Promise<void>|null=null,lastFlush=0,closed=false;
  const issues=new Map<string,string>(),lastAttempt=new Map<string,number>();let attemptOrder=0;
  const stale=(at:number)=>!at||o.now()<at||o.now()-at>=TTL;
  const live=()=>!closed&&o.isCurrent();
  const publishDay=(row:DayRecord)=>{if(live())o.onDay(row);};
  const dayIssue=(day:string,reason:string)=>{if(issues.get(day)!==reason){issues.set(day,reason);if(live())o.onDayIssue?.(day,reason)}};
  const validateDay=(day:string,row:unknown)=>assertRoutineDayRecord(o.account,day,row,o.now());
  const publishSettings=(row:SettingsRecord)=>{if(live())o.onSettings(row);};
  const status=(s:Parameters<Options["onStatus"]>[0])=>{if(live())o.onStatus(s);};
  const ensure=()=>{if(!live())throw new DOMException("Account changed","AbortError");};
  const queue=async(day:string,row:RoutineSession)=>{
    // Called with an exact account-bound journal closure. No network on taps.
    const result=await o.local.day(day,record=>queueRoutineDay(record,row));publishDay(result);
  };
  const saveSettings=async(minutes:RoutineMinutes)=>{
    ensure();const row=await o.local.settings(record=>queueRoutineSettings(record,minutes,o.id()));publishSettings(row);
  };
  const resolveSettings=async(choice:"local"|"cloud")=>{
    ensure();const row=await o.local.settings(record=>resolveRoutineSettings(record,choice,o.id()));publishSettings(row);
  };
  const readDay=async(day:string)=>{
    ensure();const remote=await o.api.readDay(day);ensure();assertRoutineRemoteDay(day,remote,o.now());
    const result=await o.local.day(day,record=>{validateDay(day,record);const next=observeRoutineDay(record,remote,o.now());validateDay(day,next);return next});publishDay(result);return result;
  };
  const readSettings=async(legacy?:RoutineMinutes|null)=>{
    ensure();const remote=await o.api.readSettings();ensure();
    const result=await o.local.settings(record=>{
      let next=observeRoutineSettings(record,remote,o.now());
      if(!next.legacyChecked){
        next={...next,legacyChecked:true};
        // Prior local settings belong to this exact account. If both differ,
        // preserve local draft and require explicit Keep Local/Use Account.
        if(legacy&&!next.pending&&(!remote||!equalMinutes(legacy,remote.minutes))){
          next={...next,pending:{id:o.id(),baseRevision:remote?undefined:null,minutes:legacy},conflict:!!remote};
        }
      }
      return next;
    });publishSettings(result);return result;
  };
  const syncDay=async(input:DayRecord)=>{
    let row=input;
    validateDay(row.day,row);if(stale(row.checkedAt))row=await readDay(row.day);
    for(let attempt=0;attempt<2&&row.pending.length;attempt++){
      ensure();validateDay(row.day,row);
      const merged=strictRoutineUnion(row.day,row.confirmed?.sessions??[],row.pending),revision=row.confirmed?.revision??null;
      if(row.confirmed&&sameRoutineRows(merged,row.confirmed.sessions)){row=await o.local.day(row.day,r=>{validateDay(row.day,r);const next=observeRoutineDay(r,row.confirmed,o.now());validateDay(row.day,next);return next});publishDay(row);return;}
      const remote=await o.api.writeDay(row.day,revision,merged);ensure();assertRoutineRemoteDay(row.day,remote,o.now());
      if(remote){row=await o.local.day(row.day,r=>{validateDay(row.day,r);const next=observeRoutineDay(r,remote,o.now());validateDay(row.day,next);return next});publishDay(row);return;}
      row=await readDay(row.day);
    }
    if(row.pending.length)throw Error("Routine day sync conflict; pending retained");
  };
  const syncSettings=async(input:SettingsRecord)=>{
    let row=input;
    if(stale(row.checkedAt))row=await readSettings();
    if(!row.pending||row.conflict)return;
    const intent=row.pending;ensure();
    const remote=await o.api.writeSettings(row.confirmed?.revision??null,intent.minutes);ensure();
    if(!remote){await readSettings();return;}
    row=await o.local.settings(current=>{
      // A newer explicit Save while the CAS was in flight must be retained.
      if(current.pending&&current.pending.id!==intent.id&&current.pending.baseRevision===intent.baseRevision&&(!current.confirmed||current.confirmed.revision<=remote.revision)){
        // The newest intent may have exactly the just-written value. Otherwise
        // rebase without discarding it or raising a conflict against our own ACK.
        if(equalMinutes(current.pending.minutes,remote.minutes))return observeRoutineSettings(current,remote,o.now());
        return {...current,confirmed:remote,checkedAt:o.now(),pending:{...current.pending,baseRevision:remote.revision},conflict:false};
      }
      return observeRoutineSettings(current,remote,o.now());
    });publishSettings(row);
  };
  const cycle=async(force:boolean,refresh:boolean,legacy?:RoutineMinutes|null)=>{
    if(!live())return;
    const day=routineDay(o.now()),failedThisCycle=new Set<string>();
    let operationFailed=false,settingsReadFailed=false,localDay:DayRecord|null=null,settings:SettingsRecord|null=null;
    const failDay=(target:string,reason:string)=>{operationFailed=true;failedThisCycle.add(target);dayIssue(target,reason)};
    try{
      // Invalid local records are retained, never repaired/dropped here. A bad
      // today must not prevent a different day or the settings from syncing.
      try{const row=await o.local.day(day,r=>r);validateDay(day,row);localDay=row;publishDay(row)}catch{failDay(day,"Local routine day failed validation; data retained")}
      ensure();
      try{settings=await o.local.settings(r=>r);publishSettings(settings)}catch{operationFailed=true}
      if(!o.online()){status("offline");return;}
      if(refresh&&localDay&&stale(localDay.checkedAt)){
        try{localDay=await readDay(day);issues.delete(day)}catch{failDay(day,"Routine day refresh deferred; data retained")}
      }
      ensure();
      if(settings&&refresh&&(stale(settings.checkedAt)||!settings.legacyChecked)){
        try{settings=await readSettings(legacy)}catch{operationFailed=true;settingsReadFailed=true}
      }
      const days=await o.local.days(),pending:DayRecord[]=[];
      for(const row of days){
        const target=validRoutineDayKey(row?.day)?row.day:"unknown";
        try{validateDay(target,row);if(row.pending.length&&!failedThisCycle.has(target))pending.push(row);else if(!row.pending.length&&!failedThisCycle.has(target)&&!stale(row.checkedAt))issues.delete(target)}
        catch{failDay(target,"Local routine day failed validation; data retained")}
      }
      const present=new Set(days.map(r=>validRoutineDayKey(r?.day)?r.day:"unknown"));present.add(day);
      for(const target of issues.keys())if(!present.has(target))issues.delete(target);
      const pendingKeys=new Set(pending.map(r=>r.day));
      for(const target of lastAttempt.keys())if(!pendingKeys.has(target)&&!failedThisCycle.has(target))lastAttempt.delete(target);
      // Keep the existing two-day write budget. Failed/conflicted dates rotate
      // behind unattempted dates instead of permanently blocking the oldest two.
      pending.sort((a,b)=>(lastAttempt.get(a.day)??0)-(lastAttempt.get(b.day)??0)||a.day.localeCompare(b.day));
      if(!pending.length&&(!settings?.pending||settings.conflict)){status(operationFailed||issues.size?"error":settings?.conflict?"local":"synced");return;}
      if(!force&&lastFlush&&o.now()>=lastFlush&&o.now()-lastFlush<ROUTINE_DIRTY_SYNC_MS){if(operationFailed||issues.size)status("error");return;}
      lastFlush=o.now();status("syncing");
      for(const row of pending.slice(0,2)){
        ensure();lastAttempt.set(row.day,++attemptOrder);
        try{await syncDay(row);issues.delete(row.day)}
        catch{failDay(row.day,"Routine day synchronization deferred or conflicted; data retained")}
      }
      ensure();
      if(settings?.pending&&!settings.conflict&&!settingsReadFailed){
        try{await syncSettings(settings)}catch{operationFailed=true}
      }
      ensure();
      const remaining=await o.local.days();const finalSettings=await o.local.settings(r=>r);
      status(operationFailed||issues.size?"error":remaining.some(r=>Array.isArray(r?.pending)&&r.pending.length)||!!finalSettings.pending?"local":"synced");
    }catch{status("error");}
  };
  const refresh=(force=false,read=false,legacy?:RoutineMinutes|null)=>{
    if(!live())return Promise.resolve();
    if(flight)return flight;
    flight=cycle(force,read,legacy).finally(()=>{flight=null;});return flight;
  };
  return {queue,saveSettings,resolveSettings,refresh,close:()=>{closed=true;}};
}
export type RoutineSyncCoordinator=ReturnType<typeof createRoutineSyncCoordinator>;
