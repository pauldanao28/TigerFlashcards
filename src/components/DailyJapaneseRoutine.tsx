"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {ChevronRight,X,BookOpen,Pencil,BookText,Headphones,Mic} from "lucide-react";
import {useRoutineCount} from "@/context/RoutineCountContext";
import {COUNT_SKILLS,normalizeTargets,type CountSkill} from "@/lib/routineCountModel";
const ACTIVITIES=[
 {id:"vocabulary",label:"Vocabulary",short:"Vocab",href:"/study",Icon:BookOpen},
 {id:"grammar",label:"Grammar",short:"Grammar",href:"/quizzes?open=grammar",Icon:Pencil},
 {id:"reading",label:"Reading",short:"Reading",href:"/quizzes?open=reader",Icon:BookText},
 {id:"listening",label:"Listening",short:"Listening",href:"/quizzes?open=listening",Icon:Headphones},
 {id:"speaking",label:"Speaking",short:"Speaking",href:"/quizzes?open=conversation",Icon:Mic},
] as const;
export default function DailyJapaneseRoutine({embedded=false}:{reviewsToday?:number;reviewGoal?:number;embedded?:boolean}){
 const routine=useRoutineCount();
 const [expanded,setExpanded]=useState(false),[editing,setEditing]=useState(false),[saving,setSaving]=useState(false);
 const [draft,setDraft]=useState(routine.targets);
 useEffect(()=>{setExpanded(false);setEditing(false);setSaving(false);},[routine.account]);
 useEffect(()=>{if(!expanded)return;const key=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!saving)setExpanded(false)};document.addEventListener("keydown",key);return ()=>document.removeEventListener("keydown",key)},[expanded,saving]);
 if(!routine.account)return null;
 const enabled=COUNT_SKILLS.filter(k=>routine.targets[k]>0),done=enabled.filter(k=>routine.counts[k]>=routine.targets[k]).length;
 const statusText=routine.status==="loading"?"Loading today’s activity…":routine.status==="synced"?"Synced":routine.status==="offline"?"Offline · pending saved locally":routine.status==="pending"?"Waiting to sync": "Sync needs attention";
 const ratio=(k:CountSkill)=>routine.targets[k]===0?0:Math.min(100,100*routine.counts[k]/routine.targets[k]);
 function bar(k:CountSkill){const target=routine.targets[k],value=routine.counts[k];return <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={k+" daily count"} aria-valuemin={0} aria-valuemax={Math.max(1,target)} aria-valuenow={Math.min(value,target)}><div className={`h-full rounded-full transition-all ${target>0&&value>=target?"bg-emerald-500":"bg-indigo-500"}`} style={{width:ratio(k)+"%"}}/></div>}
 function close(){if(!saving){setExpanded(false);setEditing(false)}}
 async function save(){setSaving(true);const ok=await routine.saveTargets(normalizeTargets(draft));setSaving(false);if(ok)setEditing(false);}
 return <section className={embedded?"mt-4 border-t border-slate-100 pt-4":"mx-4 mt-4 max-w-2xl md:mx-auto rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm"} aria-label="Daily Japanese routine">
  <button type="button" onClick={()=>setExpanded(true)} aria-haspopup="dialog" aria-expanded={expanded} className="flex w-full items-center justify-between gap-3 text-left">
   <div><p className="text-sm font-black text-slate-900">Daily Routine</p><p className="mt-0.5 text-xs text-slate-500">{done}/{enabled.length} goals complete · {statusText}</p></div><ChevronRight size={18} className="text-slate-500 shrink-0"/>
  </button>
  <div className="mt-3 grid grid-cols-5 gap-2" aria-label="Five daily activity counts">
   {ACTIVITIES.map(({id,short,Icon})=><div key={id} className="min-w-0 text-center"><Icon size={16} className="mx-auto mb-1 text-indigo-500"/><p className="truncate text-[9px] text-slate-600 font-semibold">{short}</p><p className="my-1 text-xs font-black tabular-nums text-slate-800">{routine.targets[id]?routine.counts[id]+"/"+routine.targets[id]:"Off"}</p>{bar(id)}{routine.pending[id]>0&&<p className="mt-1 text-[9px] text-amber-700">+{routine.pending[id]} pending</p>}</div>)}
  </div>
  {expanded&&<div className="fixed inset-0 z-[240] flex items-end justify-center sm:items-center">
   <button type="button" aria-label="Close daily routine" onClick={close} className="absolute inset-0 bg-slate-900/50"/>
   <div role="dialog" aria-modal="true" aria-labelledby="daily-routine-count-title" className="relative z-10 flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
    <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4"><div><p className="text-[10px] font-black uppercase text-indigo-600">毎日の日本語練習</p><h2 id="daily-routine-count-title" className="text-lg font-black text-slate-900">Daily Japanese Routine</h2><p className="text-xs text-slate-500">{statusText}</p></div><button type="button" onClick={close} aria-label="Close routine" className="rounded-full border border-slate-200 p-2"><X size={20}/></button></div>
    <div className="overflow-y-auto px-5 pb-8">
     <div className="mt-3 flex items-center justify-between gap-2"><span className="text-xs text-slate-500">Counts reset at Singapore midnight.</span>{!editing&&<button type="button" onClick={()=>{setDraft(routine.targets);setEditing(true)}} className="rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-bold text-indigo-700">Adjust goals</button>}</div>
     <div className="mt-3 space-y-3">{ACTIVITIES.map(({id,label,href,Icon})=><div key={id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
      <div className="flex items-center gap-2"><Icon size={16} className="text-indigo-600"/><span className="flex-1 text-sm font-bold text-slate-800">{label}</span><span className="text-xs font-bold tabular-nums text-slate-700">{routine.targets[id]?routine.counts[id]+"/"+routine.targets[id]:"Goal off"}</span></div>
      <div className="mt-2">{bar(id)}</div>{routine.pending[id]>0&&<p className="mt-1 text-xs text-amber-700">{routine.pending[id]} completed locally · awaiting validation</p>}
      {editing?<label className="mt-2 flex items-center gap-2 text-xs text-slate-600">Daily count <input type="number" min={0} max={100} step={1} value={draft[id]} onChange={e=>setDraft(v=>({...v,[id]:Math.max(0,Math.min(100,Math.trunc(Number(e.target.value)||0)))}))} className="w-20 rounded-md border bg-white px-2 py-1"/></label>:<Link href={href} onClick={close} className="mt-2 inline-block rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700">Practice {label}</Link>}
     </div>)}</div>
     {editing&&<div className="mt-4 flex gap-2"><button type="button" disabled={saving} onClick={()=>setEditing(false)} className="flex-1 rounded-xl border p-3 text-xs font-bold">Cancel</button><button type="button" disabled={saving} onClick={()=>void save()} className="flex-1 rounded-xl bg-indigo-600 p-3 text-xs font-black text-white disabled:opacity-50">{saving?"Saving…":"Save goals"}</button></div>}
     {routine.message&&<p className="mt-3 text-xs text-amber-700">{routine.message}</p>}{routine.status!=="synced"&&<button type="button" onClick={routine.refresh} className="mt-2 text-xs font-bold text-indigo-700">Retry sync</button>}
     <p className="mt-3 text-xs text-slate-500">Actual completed activities only. No timers or manual check marks. Your separate ten-pass Study goal stays unchanged.</p>
    </div>
   </div>
  </div>}
 </section>
}
