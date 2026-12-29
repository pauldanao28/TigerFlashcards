"use client";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useAuth } from "@/context/AuthContext";
import { createRoutineTracker, emptyRoutineSnapshot, type RoutineTracker } from "@/lib/routineTracker";
import { routineJournalPrefix, validRoutineSession, type RoutineMode, type RoutineSkill, type RoutineSession } from "@/lib/routineActiveTime";
import { createRoutineSyncCoordinator, type RoutineSyncCoordinator } from "@/lib/routineSyncCoordinator";
import { mutateRoutineDay, mutateRoutineSettings, readRoutineDays } from "@/lib/routineSyncOutbox";
import { assertRoutineDayRecord, normalizeMinutes, queueRoutineDay, queueRoutineSettings, resolveRoutineSettings, type RoutineMinutes, type SettingsRecord } from "@/lib/routineSyncModel";
import { createRoutineSyncTransport } from "@/lib/routineSyncSupabase";
import { supabase } from "@/lib/supabase";

const RoutineContext=createContext<RoutineTracker|null>(null);
const PlanContext=createContext<{record:SettingsRecord|null;save:(minutes:RoutineMinutes)=>Promise<void>;resolve:(choice:"local"|"cloud")=>Promise<void>}|null>(null);
export const useRoutinePlanSync=()=>useContext(PlanContext);
const noSubscribe=()=>()=>{};
const empty=()=>emptyRoutineSnapshot;
export function useRoutineSnapshot(){
  const tracker=useContext(RoutineContext);
  return useSyncExternalStore(tracker?.subscribe??noSubscribe,tracker?.getSnapshot??empty,empty);
}
export function useRoutinePractice(account:string|undefined|null,skill:RoutineSkill,eligible:boolean,mode:RoutineMode="interactive",sourceKey="",autoPlayback=false){
  const tracker=useContext(RoutineContext),token=useId();
  useLayoutEffect(()=>{
    if(!tracker||!account||!eligible)return;
    const unregister=tracker.register({token,account,skill,mode,autoPlayback});
    if(autoPlayback&&mode==="playback")tracker.start(token,true);
    return unregister;
  },[tracker,account,skill,eligible,mode,sourceKey,autoPlayback,token]);
  const touch=useCallback(()=>{if(eligible&&account)tracker?.touch(token,account);},[tracker,token,account,eligible]);
  return {touch,control:eligible&&account?<TimerControl token={token} account={account}/>:null};
}
// Each practice lane owns its control; no global overlay can sit behind or
// above a fullscreen modal. The token prevents two mounted lanes from showing
// timers, and native buttons participate in the lane's keyboard focus order.
function TimerControl({token,account}:{token:string;account:string}){
  const tracker=useContext(RoutineContext),view=useRoutineSnapshot();
  if(!tracker||!view.eligible||view.account!==account||view.token!==token)return null;
  const total=Math.floor(view.totals[view.eligible]/1000);
  return <div className="mx-auto my-1 flex shrink-0 items-center gap-2 rounded-full border border-indigo-100 bg-white px-2 py-1 text-[10px] font-bold text-indigo-700 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-indigo-300" aria-label="Active routine timer">
    <span className={view.active?"text-emerald-600":"text-slate-500"}>{view.eligible} · {Math.floor(total/60)}:{String(total%60).padStart(2,"0")}</span>
    <button type="button" onClick={()=>view.active?tracker.manualStop():tracker.start(token)} className="rounded-full bg-indigo-600 px-3 py-1.5 text-white focus-visible:ring-2 focus-visible:ring-indigo-400" aria-label={view.active?"Pause routine timer":"Start routine timer"}>{view.active?"Pause":"Start / Resume"}</button>
    {view.storageError&&<span className="text-amber-700" title="Local checkpoint could not be saved">Unsaved</span>}
  </div>;
}
export function RoutineTimeProvider({children}:{children:ReactNode}){
  const {user,loading,getReadAccessToken}=useAuth();
  const coordinator=useRef<RoutineSyncCoordinator|null>(null),accountRef=useRef<string|null>(null),localWrites=useRef(new Set<Promise<unknown>>());
  const [record,setRecord]=useState<SettingsRecord|null>(null);
  const instance=useRef<RoutineTracker|null>(null);
  if(!instance.current)instance.current=createRoutineTracker({
    clock:()=>({mono:performance.now(),wall:Date.now()}),foreground:()=>typeof document!=="undefined"&&document.visibilityState==="visible"&&document.hasFocus(),
    storage:()=>localStorage,id:()=>crypto.randomUUID(),
    onCheckpoint:(uid,day,row)=>{
      const task=mutateRoutineDay(uid,day,old=>queueRoutineDay(old,row)).then(result=>{
        assertRoutineDayRecord(uid,day,result,Date.now());
        if(accountRef.current===uid)instance.current?.ingestCloud(uid,day,result.confirmed?.sessions??[],result.pending);
      }).catch(()=>{instance.current?.setCloudStatus(uid,"error");});
      localWrites.current.add(task);void task.finally(()=>localWrites.current.delete(task));
    },
  });
  const tracker=instance.current;
  useLayoutEffect(()=>{const uid=loading?null:user?.id??null;accountRef.current=uid;tracker.setAccount(uid);},[tracker,user?.id,loading]);
  useEffect(()=>{
    const uid=loading?null:user?.id??null;setRecord(null);if(!uid)return;
    const abort=new AbortController();let verified=false,instanceSync:RoutineSyncCoordinator|null=null;
    const live=()=>verified&&!abort.signal.aborted&&accountRef.current===uid;
    const revoke=()=>{verified=false;abort.abort();instanceSync?.close();if(coordinator.current===instanceSync)coordinator.current=null;};
    const {data:{subscription}}=supabase.auth.onAuthStateChange((event,session)=>{if(event==="INITIAL_SESSION"&&!session&&!verified)return;if(event==="SIGNED_OUT"||event==="PASSWORD_RECOVERY"||session?.user.id!==uid){accountRef.current=null;tracker.setAccount(null);revoke();setRecord(null);}});
    const refresh=(force=false,read=false)=>{if(live())void Promise.allSettled([...localWrites.current]).then(()=>instanceSync?.refresh(force,read));};
    const visible=()=>{if(!document.hidden)refresh(false,true);else {tracker.pause();refresh(true,false);}};
    const online=()=>refresh(true,true),hide=()=>{tracker.pause();refresh(true,false);};
    document.addEventListener("visibilitychange",visible);window.addEventListener("online",online);window.addEventListener("pagehide",hide);
    const interval=window.setInterval(()=>{if(!document.hidden)refresh(false,true);},60_000);
    void(async()=>{
      try{
        // Open local data first; no network or cross-account session assumptions.
        const days=await readRoutineDays(uid);if(abort.signal.aborted||accountRef.current!==uid)return;
        for(const row of days){try{assertRoutineDayRecord(uid,row?.day,row,Date.now());tracker.ingestCloud(uid,row.day,row.confirmed?.sessions??[],row.pending)}catch{tracker.setCloudStatus(uid,"error");console.warn("Routine local journal day deferred; data retained.")}}
        const settings=await mutateRoutineSettings(uid,r=>r);if(abort.signal.aborted||accountRef.current!==uid)return;setRecord(settings);
        let legacy:RoutineMinutes|null=null;
        try{
          legacy=normalizeMinutes(JSON.parse(localStorage.getItem("flashkado-routine-settings-"+uid)??"null"));
          const prefix="flashkado-routine-v2:"+encodeURIComponent(uid)+":";
          const grouped=new Map<string,RoutineSession[]>();
          for(let n=0;n<localStorage.length;n++){const key=localStorage.key(n);if(!key?.startsWith(prefix))continue;const day=key.slice(prefix.length,prefix.length+10);try{const row=JSON.parse(localStorage.getItem(key)??"null");if(validRoutineSession(row,day)&&key===routineJournalPrefix(uid,day)+row.id)grouped.set(day,[...(grouped.get(day)??[]),row]);}catch{}}
          for(const [day,rows] of grouped){try{const result=await mutateRoutineDay(uid,day,old=>{const next=rows.reduce(queueRoutineDay,old);assertRoutineDayRecord(uid,day,next,Date.now());return next});if(abort.signal.aborted||accountRef.current!==uid)return;tracker.ingestCloud(uid,day,result.confirmed?.sessions??[],result.pending)}catch{tracker.setCloudStatus(uid,"error");console.warn("Routine legacy journal day deferred; data retained.")}}
        }catch{tracker.setCloudStatus(uid,"error");}
        if(abort.signal.aborted||accountRef.current!==uid)return;verified=true;
        const sync=createRoutineSyncCoordinator({account:uid,api:createRoutineSyncTransport(uid,()=>getReadAccessToken(uid),live,abort.signal),local:{day:(day,mutate)=>mutateRoutineDay(uid,day,mutate),days:()=>readRoutineDays(uid),settings:mutate=>mutateRoutineSettings(uid,mutate)},online:()=>navigator.onLine,isCurrent:live,now:()=>Date.now(),id:()=>crypto.randomUUID(),onDay:row=>tracker.ingestCloud(uid,row.day,row.confirmed?.sessions??[],row.pending),onSettings:setRecord,onDayIssue:(day,reason)=>console.warn("Routine day deferred:",day,reason),onStatus:status=>tracker.setCloudStatus(uid,status)});
        coordinator.current=instanceSync=sync;
        await sync.refresh(false,true,legacy);
      }catch{if(!abort.signal.aborted)tracker.setCloudStatus(uid,"error");}
    })();
    return()=>{window.clearInterval(interval);document.removeEventListener("visibilitychange",visible);window.removeEventListener("online",online);window.removeEventListener("pagehide",hide);subscription.unsubscribe();revoke();};
  },[user?.id,loading,getReadAccessToken,tracker]);
  useEffect(()=>{
    const timer=window.setInterval(()=>tracker.tick(),1000);
    const resume=()=>{tracker.refresh();if(!document.hidden&&document.hasFocus())tracker.resumePlayback();};
    const visibility=()=>{if(document.hidden)tracker.pause();else resume();};
    const hide=()=>tracker.pause();
    const storage=(event:StorageEvent)=>{if(event.key?.startsWith("flashkado-routine-v2:"))tracker.refresh();};
    document.addEventListener("visibilitychange",visibility);window.addEventListener("pagehide",hide);window.addEventListener("blur",hide);window.addEventListener("focus",resume);window.addEventListener("storage",storage);
    return()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",visibility);window.removeEventListener("pagehide",hide);window.removeEventListener("blur",hide);window.removeEventListener("focus",resume);window.removeEventListener("storage",storage);tracker.pause();};
  },[tracker]);
  const save=async(minutes:RoutineMinutes)=>{const uid=accountRef.current;if(!uid||uid!==user?.id)return;const next=await mutateRoutineSettings(uid,old=>queueRoutineSettings(old,minutes,crypto.randomUUID()));if(accountRef.current===uid)setRecord(next);};
  const resolve=async(choice:"local"|"cloud")=>{const uid=accountRef.current;if(!uid||uid!==user?.id)return;const next=await mutateRoutineSettings(uid,old=>resolveRoutineSettings(old,choice,crypto.randomUUID()));if(accountRef.current===uid)setRecord(next);};
  return <RoutineContext.Provider value={tracker}><PlanContext.Provider value={{record:record?.account===user?.id?record:null,save,resolve}}>{children}</PlanContext.Provider></RoutineContext.Provider>;
}
