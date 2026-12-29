import { ROUTINE_DIRTY_SYNC_MS, routineDay, type RoutineSession } from "./routineActiveTime";
import { equalMinutes, observeRoutineDay, observeRoutineSettings, queueRoutineDay, queueRoutineSettings, resolveRoutineSettings, sameRoutineRows, strictRoutineUnion, type DayRecord, type RemoteDay, type RoutineMinutes, type SettingsRecord, type SettingsRemote } from "./routineSyncModel";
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
type Options={account:string;api:RoutineSyncApi;local:RoutineSyncLocal;online:()=>boolean;isCurrent:()=>boolean;now:()=>number;id:()=>string;onDay:(record:DayRecord)=>void;onSettings:(record:SettingsRecord)=>void;onStatus:(status:"local"|"syncing"|"synced"|"offline"|"error")=>void};
export function createRoutineSyncCoordinator(o:Options){
  let flight:Promise<void>|null=null,lastFlush=0,closed=false;
  const live=()=>!closed&&o.isCurrent();
  const publishDay=(row:DayRecord)=>{if(live())o.onDay(row);};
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
    ensure();const remote=await o.api.readDay(day);ensure();
    const result=await o.local.day(day,record=>observeRoutineDay(record,remote,o.now()));publishDay(result);return result;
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
    if(!row.checkedAt||o.now()-row.checkedAt>TTL)row=await readDay(row.day);
    for(let attempt=0;attempt<2&&row.pending.length;attempt++){
      ensure();
      const merged=strictRoutineUnion(row.day,row.confirmed?.sessions??[],row.pending),revision=row.confirmed?.revision??null;
      if(row.confirmed&&sameRoutineRows(merged,row.confirmed.sessions)){row=await o.local.day(row.day,r=>observeRoutineDay(r,row.confirmed,o.now()));publishDay(row);return;}
      const remote=await o.api.writeDay(row.day,revision,merged);ensure();
      if(remote){row=await o.local.day(row.day,r=>observeRoutineDay(r,remote,o.now()));publishDay(row);return;}
      row=await readDay(row.day);
    }
    if(row.pending.length)throw Error("Routine day sync conflict; pending retained");
  };
  const syncSettings=async(input:SettingsRecord)=>{
    let row=input;
    if(!row.checkedAt||o.now()-row.checkedAt>TTL)row=await readSettings();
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
    const day=routineDay(o.now());
    try{
      const localDay=await o.local.day(day,r=>r),localSettings=await o.local.settings(r=>r);
      publishDay(localDay);publishSettings(localSettings);
      if(!o.online()){status("offline");return;}
      if(refresh&&(!localDay.checkedAt||o.now()-localDay.checkedAt>=TTL))await readDay(day);
      let settings=await o.local.settings(r=>r);
      if(refresh&&(!settings.checkedAt||!settings.legacyChecked||o.now()-settings.checkedAt>=TTL))settings=await readSettings(legacy);
      const days=await o.local.days(),pending=days.filter(r=>r.pending.length).sort((a,b)=>a.day.localeCompare(b.day));
      if(!pending.length&&(!settings.pending||settings.conflict)){status(settings.conflict?"local":"synced");return;}
      if(!force&&lastFlush&&o.now()-lastFlush<ROUTINE_DIRTY_SYNC_MS)return;
      lastFlush=o.now();status("syncing");
      for(const row of pending.slice(0,2)){ensure();await syncDay(row);}
      if(settings.pending&&!settings.conflict){ensure();await syncSettings(settings);}
      const remaining=await o.local.days();const finalSettings=await o.local.settings(r=>r);
      status(remaining.some(r=>r.pending.length)||!!finalSettings.pending?"local":"synced");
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
