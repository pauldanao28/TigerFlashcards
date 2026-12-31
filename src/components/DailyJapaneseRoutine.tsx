"use client";
import {useCallback,useEffect,useId,useRef,useState} from "react";
import Link from "next/link";
import {ChevronRight,ChevronDown,X,BookOpen,Pencil,BookText,Headphones,Mic} from "lucide-react";
import {useRoutineCount} from "@/context/RoutineCountContext";
import {COUNT_SKILLS,normalizeTargets,type CountSkill} from "@/lib/routineCountModel";
type ActivityChoice={label:string;href:string;hint?:string};
const ACTIVITIES:Array<{id:CountSkill;label:string;short:string;Icon:typeof BookOpen;choices:ActivityChoice[]}>=[
 {id:"vocabulary",label:"Vocabulary",short:"Vocab",Icon:BookOpen,choices:[
  {label:"Study / Reflex mode",href:"/study",hint:"Choose Reflex in Study"},
  {label:"Weak Words Quiz / Weak Rescue",href:"/quizzes?open=weak_words"},
  {label:"Learn Kana",href:"/study/kana"},
  {label:"Speed Match",href:"/minigames/speed-match"},
  {label:"Survival",href:"/minigames/survival"},
  {label:"Kanji Rain",href:"/minigames/kanji-rain"},
 ]},
 {id:"grammar",label:"Grammar",short:"Grammar",Icon:Pencil,choices:[
  {label:"Grammar Quiz",href:"/quizzes?open=grammar"},
  ...(["n5","n4","n3","n2","n1"] as const).map(level=>({label:"Grammar Lessons · "+level.toUpperCase(),href:"/learn/"+level})),
 ]},
 {id:"reading",label:"Reading",short:"Reading",Icon:BookText,choices:[
  {label:"Reader",href:"/quizzes?open=reader"},
  {label:"Reading Quiz",href:"/quizzes?open=sentence"},
  {label:"Conversation comprehension",href:"/quizzes?open=conversation",hint:"Choose Japanese → English"},
  {label:"Read Aloud",href:"/quizzes?open=reading_aloud",hint:"Understand the passage"},
 ]},
 {id:"listening",label:"Listening",short:"Listening",Icon:Headphones,choices:[
  {label:"Listening Quiz",href:"/quizzes?open=listening"},
  {label:"Watcher",href:"/quizzes?open=watch"},
  {label:"Listen & Pick",href:"/minigames/type-hear"},
 ]},
 {id:"speaking",label:"Speaking",short:"Speaking",Icon:Mic,choices:[
  {label:"Conversation speaking",href:"/quizzes?open=conversation",hint:"Choose English → Japanese"},
  {label:"Sentence production",href:"/quizzes?open=sentence",hint:"Switch on English → Japanese production"},
  {label:"Read Aloud / Shadowing",href:"/quizzes?open=reading_aloud",hint:"Complete a full repeat"},
  {label:"Use in real life",href:"/stats",hint:"Choose a vocabulary card first"},
 ]},
];
export default function DailyJapaneseRoutine({embedded=false}:{reviewsToday?:number;reviewGoal?:number;embedded?:boolean}){
 const routine=useRoutineCount();
 const [expanded,setExpanded]=useState(false),[editing,setEditing]=useState(false),[saving,setSaving]=useState(false);
 const [draft,setDraft]=useState(routine.targets);
 const [activeSkill,setActiveSkill]=useState<CountSkill|null>(null);
 const triggerRef=useRef<HTMLButtonElement>(null),closeRef=useRef<HTMLButtonElement>(null);
 const pickerId=useId();
 const close=useCallback((restoreFocus=true)=>{if(!saving){setExpanded(false);setEditing(false);setActiveSkill(null);if(restoreFocus)triggerRef.current?.focus()}},[saving]);
 useEffect(()=>{setExpanded(false);setEditing(false);setSaving(false);setActiveSkill(null);},[routine.account]);
 useEffect(()=>{if(expanded)closeRef.current?.focus()},[expanded]);
 useEffect(()=>{if(!expanded)return;const key=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!saving){e.preventDefault();close()}};document.addEventListener("keydown",key);return ()=>document.removeEventListener("keydown",key)},[expanded,saving,close]);
 if(!routine.account)return null;
 const enabled=COUNT_SKILLS.filter(k=>routine.targets[k]>0),done=enabled.filter(k=>routine.counts[k]>=routine.targets[k]).length;
 const statusText=routine.status==="loading"?"Loading today’s activity…":routine.status==="synced"?"Synced":routine.status==="offline"?"Offline · pending saved locally":routine.status==="pending"?"Waiting to sync": "Sync needs attention";
 const ratio=(k:CountSkill)=>routine.targets[k]===0?0:Math.min(100,100*routine.counts[k]/routine.targets[k]);
 function bar(k:CountSkill){const target=routine.targets[k],value=routine.counts[k];return <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={k+" daily count"} aria-valuemin={0} aria-valuemax={Math.max(1,target)} aria-valuenow={Math.min(value,target)}><div className={`h-full rounded-full transition-all ${target>0&&value>=target?"bg-emerald-500":"bg-indigo-500"}`} style={{width:ratio(k)+"%"}}/></div>}
 async function save(){setSaving(true);const ok=await routine.saveTargets(normalizeTargets(draft));setSaving(false);if(ok)setEditing(false);}
 return <section className={embedded?"mt-4 border-t border-slate-100 pt-4":"mx-4 mt-4 max-w-2xl md:mx-auto rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm"} aria-label="Daily Japanese routine">
  <button type="button" ref={triggerRef} onClick={()=>{setActiveSkill(null);setExpanded(true)}} aria-haspopup="dialog" aria-expanded={expanded} className="flex w-full items-center justify-between gap-3 text-left">
   <div><p className="text-sm font-black text-slate-900">Daily Routine</p><p className="mt-0.5 text-xs text-slate-500">{done}/{enabled.length} goals complete · {statusText}</p></div><ChevronRight size={18} className="text-slate-500 shrink-0"/>
  </button>
  <div className="mt-3 grid grid-cols-5 gap-2" aria-label="Five daily activity counts">
   {ACTIVITIES.map(({id,short,Icon})=><div key={id} className="min-w-0 text-center"><Icon size={16} className="mx-auto mb-1 text-indigo-500"/><p className="truncate text-[9px] text-slate-600 font-semibold">{short}</p><p className="my-1 text-xs font-black tabular-nums text-slate-800">{routine.targets[id]?routine.counts[id]+"/"+routine.targets[id]:"Off"}</p>{bar(id)}{routine.pending[id]>0&&<p className="mt-1 text-[9px] text-amber-700">+{routine.pending[id]} pending</p>}</div>)}
  </div>
  {expanded&&<div className="fixed inset-0 z-[240] flex items-end justify-center sm:items-center">
   <button type="button" aria-label="Close daily routine" tabIndex={-1} onClick={()=>close()} className="absolute inset-0 bg-slate-900/50"/>
   <div role="dialog" aria-modal="true" aria-labelledby={pickerId+"-title"} className="relative z-10 flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
    <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4"><div><p className="text-[10px] font-black uppercase text-indigo-600">毎日の日本語練習</p><h2 id={pickerId+"-title"} className="text-lg font-black text-slate-900">Daily Japanese Routine</h2><p className="text-xs text-slate-500">{statusText}</p></div><button type="button" ref={closeRef} onClick={()=>close()} aria-label="Close routine" className="rounded-full border border-slate-200 p-2"><X size={20}/></button></div>
    <div className="overflow-y-auto px-5 pb-8">
     <div className="mt-3 flex items-center justify-between gap-2"><span className="text-xs text-slate-500">Counts reset at Singapore midnight.</span>{!editing&&<button type="button" onClick={()=>{setDraft(routine.targets);setActiveSkill(null);setEditing(true)}} className="rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-bold text-indigo-700">Adjust goals</button>}</div>
     <div className="mt-3 space-y-3">{ACTIVITIES.map(({id,label,choices,Icon})=><div key={id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
      <div className="flex items-center gap-2"><Icon size={16} className="text-indigo-600"/><span className="flex-1 text-sm font-bold text-slate-800">{label}</span><span className="text-xs font-bold tabular-nums text-slate-700">{routine.targets[id]?routine.counts[id]+"/"+routine.targets[id]:"Goal off"}</span></div>
      <div className="mt-2">{bar(id)}</div>{routine.pending[id]>0&&<p className="mt-1 text-xs text-amber-700">{routine.pending[id]} completed locally · awaiting validation</p>}
      {editing?<label className="mt-2 flex items-center gap-2 text-xs text-slate-600">Daily count <input type="number" min={0} max={100} step={1} value={draft[id]} onChange={e=>setDraft(v=>({...v,[id]:Math.max(0,Math.min(100,Math.trunc(Number(e.target.value)||0)))}))} className="w-20 rounded-md border bg-white px-2 py-1"/></label>:<div className="mt-2">
       <button type="button" aria-expanded={activeSkill===id} aria-controls={pickerId+"-"+id} onClick={()=>setActiveSkill(current=>current===id?null:id)} className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 text-left text-xs font-bold text-slate-700 focus-visible:outline-2 focus-visible:outline-indigo-600">Practice {label}<ChevronDown size={16} aria-hidden="true" className={activeSkill===id?"rotate-180":""}/></button>
       <ul id={pickerId+"-"+id} hidden={activeSkill!==id} className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {activeSkill===id&&choices.map(({label:choiceLabel,href,hint})=><li key={choiceLabel}><Link href={href} prefetch={false} onNavigate={()=>close(false)} className="flex min-h-[44px] items-center justify-between gap-2 px-3 py-2 text-xs text-slate-700 focus-visible:outline-2 focus-visible:outline-indigo-600"><span><span className="block font-bold">{choiceLabel}</span>{hint&&<span className="mt-0.5 block text-slate-500">{hint}</span>}</span><ChevronRight size={14} aria-hidden="true" className="shrink-0 text-slate-400"/></Link></li>)}
       </ul>
      </div>}
     </div>)}</div>
     {editing&&<div className="mt-4 flex gap-2"><button type="button" disabled={saving} onClick={()=>setEditing(false)} className="flex-1 rounded-xl border p-3 text-xs font-bold">Cancel</button><button type="button" disabled={saving} onClick={()=>void save()} className="flex-1 rounded-xl bg-indigo-600 p-3 text-xs font-black text-white disabled:opacity-50">{saving?"Saving…":"Save goals"}</button></div>}
     {routine.message&&<p className="mt-3 text-xs text-amber-700">{routine.message}</p>}{routine.status!=="synced"&&<button type="button" onClick={routine.refresh} className="mt-2 text-xs font-bold text-indigo-700">Retry sync</button>}
     <p className="mt-3 text-xs text-slate-500">Actual completed activities only. No timers or manual check marks. Your separate ten-pass Study goal stays unchanged.</p>
    </div>
   </div>
  </div>}
 </section>
}
