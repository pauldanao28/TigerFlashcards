"use client";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useAuth } from "@/context/AuthContext";
import { createRoutineTracker, emptyRoutineSnapshot, type RoutineTracker } from "@/lib/routineTracker";
import type { RoutineMode, RoutineSkill } from "@/lib/routineActiveTime";

const RoutineContext=createContext<RoutineTracker|null>(null);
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
  const {user,loading}=useAuth();
  const instance=useRef<RoutineTracker|null>(null);
  if(!instance.current)instance.current=createRoutineTracker({
    clock:()=>({mono:performance.now(),wall:Date.now()}),foreground:()=>typeof document!=="undefined"&&document.visibilityState==="visible"&&document.hasFocus(),
    storage:()=>localStorage,id:()=>crypto.randomUUID(),
  });
  const tracker=instance.current;
  useLayoutEffect(()=>{tracker.setAccount(loading?null:user?.id??null);},[tracker,user?.id,loading]);
  useEffect(()=>{
    const timer=window.setInterval(()=>tracker.tick(),1000);
    const resume=()=>{tracker.refresh();if(!document.hidden&&document.hasFocus())tracker.resumePlayback();};
    const visibility=()=>{if(document.hidden)tracker.pause();else resume();};
    const hide=()=>tracker.pause();
    const storage=(event:StorageEvent)=>{if(event.key?.startsWith("flashkado-routine-v2:"))tracker.refresh();};
    document.addEventListener("visibilitychange",visibility);window.addEventListener("pagehide",hide);window.addEventListener("blur",hide);window.addEventListener("focus",resume);window.addEventListener("storage",storage);
    return()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",visibility);window.removeEventListener("pagehide",hide);window.removeEventListener("blur",hide);window.removeEventListener("focus",resume);window.removeEventListener("storage",storage);tracker.pause();};
  },[tracker]);
  return <RoutineContext.Provider value={tracker}>{children}</RoutineContext.Provider>;
}
