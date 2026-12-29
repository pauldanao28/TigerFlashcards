"use client";
import { useEffect, useState } from "react";
import { useRoutinePlanSync, useRoutineSnapshot } from "@/context/RoutineTimeContext";
import { normalizeMinutes } from "@/lib/routineSyncModel";
import { ROUTINE_SKILLS, type RoutineSkill } from "@/lib/routineActiveTime";
import Link from "next/link";
import { ChevronRight, X, BookOpen, Pencil, BookText, Headphones, Mic } from "lucide-react";
import { useAuth } from "@/context/AuthContext";

type Activity = { id: RoutineSkill; label: string; href: string };
const ACTIVITIES: Activity[] = [
  { id: "vocabulary", label: "Vocabulary", href: "/study" },
  { id: "grammar", label: "Grammar", href: "/quizzes?open=grammar" },
  { id: "reading", label: "Reading", href: "/quizzes?open=reader" },
  { id: "listening", label: "Listening", href: "/quizzes?open=listening" },
  { id: "speaking", label: "Speaking", href: "/quizzes?open=conversation" },
];
const DEFAULT_MINUTES: Record<string, number> = { vocabulary: 5, grammar: 5, reading: 5, listening: 5, speaking: 5 };
const read = <T,>(key: string, fallback: T): T => {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch { return fallback; }
};

export default function DailyJapaneseRoutine({ reviewsToday = 0, reviewGoal = 100, embedded = false }: { reviewsToday?: number; reviewGoal?: number; embedded?: boolean }) {
  const { user } = useAuth();
  const uid = user?.id;
  const timer = useRoutineSnapshot();
  const plan=useRoutinePlanSync();
  const accountPlan=plan?.record&&plan.record.account===uid?plan.record:null;
  const [minutes, setMinutes] = useState<Record<string, number>>(DEFAULT_MINUTES);
  const [manualDone, setManualDone] = useState<Partial<Record<RoutineSkill, boolean>>>({});
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [setup, setSetup] = useState(false);
  const [budget, setBudget] = useState(25);
  const [focus, setFocus] = useState("balanced");
  const [loadedFor, setLoadedFor] = useState("");
  const [storageWarning,setStorageWarning]=useState(false);
  const settingsKey=uid?`flashkado-routine-settings-${uid}`:"";
  const doneKey=uid&&timer.day?`flashkado-routine-v2-manual-${uid}-${timer.day}`:"";
  const ready=!!uid&&timer.account===uid&&!!doneKey&&loadedFor===doneKey;
  useEffect(()=>{
    if(!uid||timer.account!==uid||!doneKey){setLoadedFor("");return;}
    const stored=read<Record<string,number>|null>(settingsKey,null);
    setSetup(!stored);
    setMinutes(Object.fromEntries(ROUTINE_SKILLS.map(skill=>[skill,Number.isFinite(stored?.[skill])?Math.min(60,Math.max(0,stored![skill])):5])));
    setManualDone(read(doneKey,{}));
    setLoadedFor(doneKey);setEditing(false);setExpanded(false);setStorageWarning(false);
  },[uid,timer.account,doneKey,settingsKey]);
  useEffect(()=>{
    if(!expanded)return;
    const onKey=(event:KeyboardEvent)=>{if(event.key==="Escape")setExpanded(false);};
    document.addEventListener("keydown",onKey);return()=>document.removeEventListener("keydown",onKey);
  },[expanded]);
  useEffect(()=>{if(!ready||editing||!accountPlan)return;const synced=accountPlan.pending?.minutes??accountPlan.confirmed?.minutes;if(synced){setMinutes(synced);setSetup(false);}},[ready,editing,accountPlan]);
  const saveMinutes=(values:Record<string,number>)=>{
    if(!ready)return;
    const clean=normalizeMinutes(Object.fromEntries(ROUTINE_SKILLS.map(skill=>[skill,Math.round(values[skill]??0)])));if(!clean)return;
    setMinutes(clean);
    try{localStorage.setItem(settingsKey,JSON.stringify(clean));setStorageWarning(false);}catch{setStorageWarning(true);}
    void plan?.save(clean).catch(()=>setStorageWarning(true));
  };
  const markManual=(skill:RoutineSkill,value:boolean)=>{
    if(!ready)return;
    const next={...manualDone,[skill]:value};
    setManualDone(next);
    try{localStorage.setItem(doneKey,JSON.stringify(next));setStorageWarning(false);}catch{setStorageWarning(true);}
  };
  const measured=(skill:RoutineSkill)=>Math.floor(timer.totals[skill]/1000);
  const allocate = (choice: string, total: number) => {
    setFocus(choice); setBudget(total);
    const weights: Record<string, number[]> = { balanced: [1,1,1,1,1], speaking: [1,1,1,2,3], vocabulary: [3,1,1,1,1], comprehension: [1,1,3,3,1] };
    const w = weights[choice] || weights.balanced;
    const sum = w.reduce((a,b) => a+b, 0);
    const vals = w.map(x => Math.floor(total*x/sum));
    for (let i = 0, rest = total-vals.reduce((a,b)=>a+b,0); rest > 0; i++,rest--) vals[i%5]++;
    setMinutes(Object.fromEntries(ACTIVITIES.map((a,i)=>[a.id,vals[i]])));
  };
  const saveSetup = (skip = false) => {
    const values = skip ? DEFAULT_MINUTES : minutes;
    setMinutes(values);
    saveMinutes(values);
    setSetup(false);
  };
  if (!uid || !ready) return null;
  if (setup) return (
    <section className="mx-4 mt-4 max-w-2xl md:mx-auto rounded-2xl border border-indigo-100 bg-white p-5 shadow-sm">
      <p className="text-xs font-black uppercase text-indigo-600">Your learning commitment</p>
      <h2 className="mt-1 text-xl font-black text-slate-900">Build your daily Japanese plan</h2>
      <p className="mt-1 text-sm text-slate-500">Choose your time and focus. Adjust it anytime. Your existing Daily Goals stay unchanged.</p>
      <p className="mt-4 text-xs font-bold">How many minutes per day?</p>
      <div className="mt-2 flex flex-wrap gap-2">{[10,15,25,40,60].map(n=><button key={n} type="button" onClick={()=>allocate(focus,n)} className={"rounded-lg border px-3 py-2 text-sm font-bold "+(budget===n?"border-indigo-500 bg-indigo-50 text-indigo-700":"border-slate-200")}>{n} min</button>)}</div>
      <p className="mt-4 text-xs font-bold">What would you like to focus on?</p>
      <div className="mt-2 grid grid-cols-2 gap-2">{[{id:"balanced",label:"Balanced"},{id:"speaking",label:"Speaking"},{id:"vocabulary",label:"Vocabulary"},{id:"comprehension",label:"Reading & Listening"}].map(o=><button key={o.id} type="button" onClick={()=>allocate(o.id,budget)} className={"rounded-lg border p-3 text-left text-xs font-bold "+(focus===o.id?"border-indigo-500 bg-indigo-50 text-indigo-700":"border-slate-200")}>{o.label}</button>)}</div>
      <p className="mt-4 text-xs font-bold">Fine-tune your daily minutes</p>
      <div className="mt-2 space-y-2">{ACTIVITIES.map(a=><label key={a.id} className="flex items-center justify-between gap-2 text-sm"><span>{a.label}</span><span><input type="number" min={0} max={60} value={minutes[a.id]||0} onChange={e=>setMinutes(p=>({...p,[a.id]:Math.max(0,Math.min(60,Number(e.target.value)||0))}))} className="w-16 rounded-lg border p-2 text-right" /> min</span></label>)}</div>
      <p className="mt-3 text-xs text-slate-500">Total: {Object.values(minutes).reduce((a,b)=>a+b,0)} minutes/day</p>
      <button type="button" onClick={()=>saveSetup()} className="mt-4 w-full rounded-xl bg-indigo-600 p-3 text-sm font-black text-white">Save my commitment</button>
      <button type="button" onClick={()=>saveSetup(true)} className="mt-2 w-full p-2 text-xs font-semibold text-slate-500">Skip · Use balanced 25-minute plan</button>
    </section>
  );

  const total = ACTIVITIES.reduce((sum, a) => sum + (minutes[a.id] || 0), 0);
  const vocabGoalMet = reviewsToday >= reviewGoal;
  const planned = ACTIVITIES.filter(a => (minutes[a.id] || 0) > 0).length;
  const completed = ACTIVITIES.filter(a => (minutes[a.id] || 0) > 0 && measured(a.id) >= minutes[a.id] * 60).length;
  return (
    <section className={embedded ? "mt-4 border-t border-slate-100 pt-4" : "mx-4 mt-4 max-w-2xl md:mx-auto rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm"} aria-label="Daily Japanese routine">
      <button type="button" onClick={() => setExpanded(v => !v)} aria-haspopup="dialog" aria-expanded={expanded} className="flex w-full items-center justify-between gap-3 text-left">
        <div className="min-w-0">
          <p className="text-sm font-black text-slate-900">Daily Routine</p>
          <p className="mt-0.5 text-xs text-slate-500">{completed}/{planned} timed goals · {total} min planned</p>
        </div>
        <ChevronRight size={18} className="shrink-0 text-slate-500" />
      </button>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-indigo-500 transition-all" style={{ width: `${planned ? completed / planned * 100 : 0}%` }}/></div>
      {<div className="mt-3 grid grid-cols-5 gap-1" aria-label="Routine activity status">
        {ACTIVITIES.map((a, i) => {
          const Icon = [BookOpen, Pencil, BookText, Headphones, Mic][i];
          const target = (minutes[a.id] || 0) * 60;
          const done = target > 0 && measured(a.id) >= target;
          return <div key={a.id} className="flex min-w-0 flex-col items-center gap-1">
            <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${done ? "bg-emerald-50 text-emerald-600" : "bg-slate-100 text-slate-500"}`}><Icon size={16} /></span>
            <span className="max-w-full truncate text-[9px] font-semibold text-slate-500">{a.id === "vocabulary" ? "Vocab" : a.label}</span>
            <div className="h-1 w-full overflow-hidden rounded-full bg-slate-100"><div className={"h-full rounded-full "+(done?"bg-emerald-500":"bg-indigo-500")} style={{width:`${target?Math.min(100,measured(a.id)/target*100):0}%`}}/></div>
            <span className="text-[9px] tabular-nums text-slate-500">{target?`${Math.floor(measured(a.id)/60)}/${minutes[a.id]}m`:"Skipped"}</span>
          </div>;
        })}
      </div>}
      {expanded && <div className="fixed inset-0 z-[240] flex items-end justify-center sm:items-center" role="presentation">
        <button type="button" aria-label="Close daily routine" onClick={() => setExpanded(false)} className="absolute inset-0 bg-slate-900/50" />
        <div role="dialog" aria-modal="true" aria-labelledby="daily-routine-modal-title" className="relative z-10 flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
          <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
            <div><p className="text-[10px] font-black uppercase text-indigo-600">毎日の日本語練習</p><h2 id="daily-routine-modal-title" className="text-lg font-black text-slate-900">Daily Japanese Routine</h2><p className="text-xs text-slate-500">{completed}/{planned} timed goals · {total} min planned</p></div>
            <button type="button" onClick={() => setExpanded(false)} aria-label="Close routine" className="rounded-full border border-slate-200 p-2"><X size={20}/></button>
          </div>
          <div id="daily-routine-details" className="overflow-y-auto px-5 pb-8">
        <div className="mt-3 flex justify-end"><button type="button" onClick={() => { if(editing)saveMinutes(minutes);setEditing(v => !v); }} className="rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-bold text-indigo-700">{editing ? "Save minutes" : "Adjust minutes"}</button></div>
      <div className="mt-3 space-y-3">
        {ACTIVITIES.map(a => {
          const target = (minutes[a.id] || 0) * 60;
          const seconds=measured(a.id),remaining=Math.max(0,target-seconds);
          const timedDone=target>0&&seconds>=target;
          const autoDone=a.id==="vocabulary"&&vocabGoalMet;
          return <div key={a.id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
            <div className="flex items-center gap-2">
              <input aria-label={`Manually complete ${a.label}`} type="checkbox" checked={!!manualDone[a.id]} disabled={target===0} onChange={e=>markManual(a.id,e.target.checked)} className="h-4 w-4 accent-indigo-600"/>
              <span className="flex-1 text-sm font-bold text-slate-800">{a.label}{autoDone&&<span className="ml-2 text-[10px] text-emerald-600">Review goal met</span>}{manualDone[a.id]&&<span className="ml-2 text-[10px] text-slate-500">Manual done</span>}</span>
              <span className="text-xs tabular-nums text-slate-600">{target===0?"Skipped":timedDone?"Timed goal met":`${Math.floor(remaining/60)}:${String(remaining%60).padStart(2,"0")} left`}</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200"><div className={"h-full rounded-full "+(timedDone?"bg-emerald-500":"bg-indigo-500")} style={{width:`${target?Math.min(100,seconds/target*100):0}%`}}/></div>
            <p className="mt-1 text-xs tabular-nums text-slate-600">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")} active / {minutes[a.id]} min</p>
            {editing&&<label className="mt-2 flex items-center gap-2 text-xs text-slate-600">Daily minutes <input type="number" min={0} max={60} value={minutes[a.id]??5} onChange={e=>setMinutes(p=>({...p,[a.id]:Math.max(0,Math.min(60,Number(e.target.value)||0))}))} className="w-16 rounded-md border bg-white px-2 py-1"/></label>}
            <div className="mt-2 flex items-center gap-2">
              <Link href={a.href} onClick={()=>setExpanded(false)} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white">Open {a.label}</Link>
            </div>
          </div>;
        })}
      </div>
      <p className="mt-3 text-xs text-slate-500">Active practice time is measured in the focused practice screen. Manual Done and review goals are separate; old Home-only seconds are not counted. Time and plan sync in the background, never per tap.</p>
      <p className="mt-2 text-xs text-slate-500" role="status">{timer.cloudStatus==="synced"?"Account time synced":timer.cloudStatus==="syncing"?"Syncing account time…":timer.cloudStatus==="offline"?"Offline · local time retained":timer.cloudStatus==="error"?"Sync unavailable · local time retained":"Local time, pending sync"} · {Math.floor(Object.values(timer.confirmedTotals).reduce((n,v)=>n+v,0)/60000)} confirmed min</p>
      {accountPlan?.conflict&&<div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"><p className="font-bold">Your local plan differs from the account plan.</p><p className="mt-1">Local {ROUTINE_SKILLS.map(skill=>skill+" "+(accountPlan.pending?.minutes[skill]??0)+"m").join(" · ")}</p><p className="mt-1">Account {ROUTINE_SKILLS.map(skill=>skill+" "+(accountPlan.confirmed?.minutes[skill]??0)+"m").join(" · ")}</p><div className="mt-2 flex gap-2"><button type="button" onClick={()=>void plan?.resolve("local").catch(()=>setStorageWarning(true))} className="rounded-lg bg-indigo-600 px-3 py-2 font-bold text-white">Keep local</button><button type="button" onClick={()=>void plan?.resolve("cloud").catch(()=>setStorageWarning(true))} className="rounded-lg border bg-white px-3 py-2 font-bold">Use account</button></div></div>}
      {(storageWarning||timer.storageError)&&<p role="status" className="mt-2 text-xs text-amber-700">Local storage unavailable. Recent changes may not survive closing the app.</p>}
      </div></div></div>}
    </section>
  );
}
