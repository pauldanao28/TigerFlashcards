"use client";
import {useCallback,useEffect,useId,useRef,useState,type PointerEvent as ReactPointerEvent} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {ChevronRight,ChevronLeft,X,BookOpen,Pencil,BookText,Headphones,Mic} from "lucide-react";
import {useRoutineCount} from "@/context/RoutineCountContext";
import {COUNT_SKILLS,normalizeTargets,type CountSkill} from "@/lib/routineCountModel";
type ActivityChoice={label:string;href:string;hint?:string};
type PracticeDrag={pointerId:number;skill:CountSkill;account:string;startX:number;startY:number;moved:boolean;tab:HTMLButtonElement};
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
 const routine=useRoutineCount(),router=useRouter();
 const [expanded,setExpanded]=useState(false),[editing,setEditing]=useState(false),[saving,setSaving]=useState(false);
 const [draft,setDraft]=useState(routine.targets);
 const [activeSkill,setActiveSkill]=useState<CountSkill|null>(null);
 const triggerRef=useRef<HTMLButtonElement>(null),closeRef=useRef<HTMLButtonElement>(null);
 const dialogRef=useRef<HTMLDivElement>(null),listRef=useRef<HTMLDivElement>(null);
 const practiceRefs=useRef<Partial<Record<CountSkill,HTMLButtonElement|null>>>({});
 const tabRefs=useRef<Partial<Record<CountSkill,HTMLButtonElement|null>>>({});
 const returnSkill=useRef<CountSkill|null>(null);
 const pickerId=useId();
 const dragRef=useRef<PracticeDrag|null>(null);
 const pressedPointers=useRef(new Set<number>());
 const suppressRowClick=useRef(false);
 const [dragIndex,setDragIndex]=useState<number|null>(null);
 const cancelDrag=useCallback(()=>{
  const drag=dragRef.current;
  dragRef.current=null;setDragIndex(null);
  if(drag){
   suppressRowClick.current=true;
   try{if(drag.tab.hasPointerCapture(drag.pointerId))drag.tab.releasePointerCapture(drag.pointerId)}catch{/* capture already gone */}
  }
 },[]);

 const selected=ACTIVITIES.find(a=>a.id===activeSkill);
 const changeSkill=(id:CountSkill)=>setActiveSkill(id);
 const beginPractice=(id:CountSkill)=>{returnSkill.current=id;changeSkill(id)};
 const backToOverview=()=>{cancelDrag();setActiveSkill(null)};
 const close=useCallback((restoreFocus=true)=>{if(!saving){cancelDrag();setExpanded(false);setEditing(false);setActiveSkill(null);returnSkill.current=null;if(restoreFocus)triggerRef.current?.focus()}},[saving,cancelDrag]);
 useEffect(()=>{cancelDrag();pressedPointers.current.clear();setExpanded(false);setEditing(false);setSaving(false);setActiveSkill(null);returnSkill.current=null;},[routine.account,cancelDrag]);
 // Capture second fingers even outside the tab or panel. A fresh independent press
 // clears click suppression; the cancelled gesture may not navigate via a native click.
 useEffect(()=>{
  if(!expanded)return;
  const down=(e:PointerEvent)=>{
   const pointers=pressedPointers.current;
   if(pointers.size===0&&!dragRef.current)suppressRowClick.current=false;
   pointers.add(e.pointerId);
   const drag=dragRef.current;
   if(drag&&drag.pointerId!==e.pointerId)cancelDrag();
  };
  const up=(e:PointerEvent)=>{pressedPointers.current.delete(e.pointerId)};
  const cancelled=(e:PointerEvent)=>{up(e);if(dragRef.current?.pointerId===e.pointerId)cancelDrag()};
  const blur=()=>{pressedPointers.current.clear();cancelDrag()};
  document.addEventListener("pointerdown",down,true);
  document.addEventListener("pointerup",up,true);
  document.addEventListener("pointercancel",cancelled,true);
  window.addEventListener("blur",blur);
  return ()=>{
   document.removeEventListener("pointerdown",down,true);
   document.removeEventListener("pointerup",up,true);
   document.removeEventListener("pointercancel",cancelled,true);
   window.removeEventListener("blur",blur);
   pressedPointers.current.clear();cancelDrag();
  };
 },[expanded,cancelDrag]);
 const hitChoice=(drag:PracticeDrag,x:number,y:number)=>{
  const row=document.elementFromPoint(x,y)?.closest<HTMLElement>("[data-practice-choice]");
  if(!row||!listRef.current?.contains(row)||row.dataset.practiceSkill!==drag.skill)return null;
  const index=Number(row.dataset.practiceChoice);
  const activity=ACTIVITIES.find(a=>a.id===drag.skill);
  return Number.isInteger(index)&&index>=0&&activity?.choices[index]?index:null;
 };
 const startDrag=(e:ReactPointerEvent<HTMLButtonElement>,skill:CountSkill)=>{
  if(!e.isPrimary||e.pointerType!=="touch"||e.button!==0||!routine.account||pressedPointers.current.size>1||dragRef.current)return;
  const tab=e.currentTarget;
  try{tab.setPointerCapture(e.pointerId)}catch{return}
  dragRef.current={pointerId:e.pointerId,skill,account:routine.account,startX:e.clientX,startY:e.clientY,moved:false,tab};
  suppressRowClick.current=false;
  changeSkill(skill);
 };
 const moveDrag=(e:ReactPointerEvent<HTMLButtonElement>)=>{
  const drag=dragRef.current;if(!drag||drag.pointerId!==e.pointerId)return;
  if(drag.account!==routine.account||activeSkill!==drag.skill){cancelDrag();return}
  if(!drag.moved&&Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<8)return;
  drag.moved=true;setDragIndex(hitChoice(drag,e.clientX,e.clientY));
 };
 const finishDrag=(e:ReactPointerEvent<HTMLButtonElement>)=>{
  const drag=dragRef.current;if(!drag||drag.pointerId!==e.pointerId)return;
  const index=drag.moved&&drag.account===routine.account&&activeSkill===drag.skill?hitChoice(drag,e.clientX,e.clientY):null;
  const href=index===null?undefined:ACTIVITIES.find(a=>a.id===drag.skill)?.choices[index]?.href;
  cancelDrag();
  if(href){close(false);router.push(href)}
 };
 const stopDrag=(e:ReactPointerEvent<HTMLButtonElement>)=>{if(dragRef.current?.pointerId===e.pointerId)cancelDrag()};

 useEffect(()=>{
  if(!expanded)return;
  if(activeSkill){tabRefs.current[activeSkill]?.focus();if(listRef.current)listRef.current.scrollTop=0}
  else if(returnSkill.current){practiceRefs.current[returnSkill.current]?.focus();returnSkill.current=null}
  else closeRef.current?.focus();
 },[expanded,activeSkill]);
 useEffect(()=>{
  if(!expanded)return;
  const key=(e:KeyboardEvent)=>{
   if(e.key==="Escape"&&!saving){e.preventDefault();close();return}
   if(e.key!=="Tab")return;
   const dialog=dialogRef.current;if(!dialog)return;
   const items=Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),[tabindex]')).filter(el=>el.tabIndex>=0&&el.getClientRects().length>0);
   const first=items[0],last=items[items.length-1];if(!first||!last){e.preventDefault();return}
   const focused=document.activeElement;
   if(!dialog.contains(focused)||(e.shiftKey?focused===first:focused===last)){e.preventDefault();(e.shiftKey?last:first).focus()}
  };
  document.addEventListener("keydown",key);return ()=>document.removeEventListener("keydown",key)
 },[expanded,saving,close]);
 if(!routine.account)return null;
 const enabled=COUNT_SKILLS.filter(k=>routine.targets[k]>0),done=enabled.filter(k=>routine.counts[k]>=routine.targets[k]).length;
 const statusText=routine.memoryOnly?"Keep this tab open until your activity is saved.":routine.status==="loading"?"Loading today’s activity…":routine.status==="offline"?"Offline":routine.status==="error"?"Could not update activity. Try again.":null;
 const showPending=routine.memoryOnly||routine.status==="offline"||routine.status==="error";
 const ratio=(k:CountSkill)=>routine.targets[k]===0?0:Math.min(100,100*routine.counts[k]/routine.targets[k]);
 function bar(k:CountSkill){const target=routine.targets[k],value=routine.counts[k];return <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={k+" daily count"} aria-valuemin={0} aria-valuemax={Math.max(1,target)} aria-valuenow={Math.min(value,target)}><div className={`h-full rounded-full transition-all ${target>0&&value>=target?"bg-emerald-500":"bg-indigo-500"}`} style={{width:ratio(k)+"%"}}/></div>}
 async function save(){setSaving(true);const ok=await routine.saveTargets(normalizeTargets(draft));setSaving(false);if(ok)setEditing(false);}
 return <section className={embedded?"mt-4 border-t border-slate-100 pt-4":"mx-4 mt-4 max-w-2xl md:mx-auto rounded-2xl border border-indigo-100 bg-white p-4 shadow-sm"} aria-label="Daily Japanese routine">
  <button type="button" ref={triggerRef} onClick={()=>{returnSkill.current=null;setActiveSkill(null);setExpanded(true)}} aria-haspopup="dialog" aria-expanded={expanded} className="flex w-full items-center justify-between gap-3 text-left">
   <div><p className="text-sm font-black text-slate-900">Daily Routine</p><p className="mt-0.5 text-xs text-slate-500">{done}/{enabled.length} goals complete{statusText ? ` · ${statusText}` : ""}</p></div><ChevronRight size={18} className="text-slate-500 shrink-0"/>
  </button>
  <div className="mt-3 grid grid-cols-5 gap-2" aria-label="Five daily activity counts">
   {ACTIVITIES.map(({id,short,Icon})=><div key={id} className="min-w-0 text-center"><Icon size={16} className="mx-auto mb-1 text-indigo-500"/><p className="truncate text-[9px] text-slate-600 font-semibold">{short}</p><p className="my-1 text-xs font-black tabular-nums text-slate-800">{routine.targets[id]?routine.counts[id]+"/"+routine.targets[id]:"Off"}</p>{bar(id)}{showPending&&routine.pending[id]>0&&<p className="mt-1 text-[9px] text-amber-700">+{routine.pending[id]} waiting</p>}</div>)}
  </div>
  {/* The picker reserves room for its longest six-choice list; the safe viewport caps height. */}
  {expanded&&<div className="fixed inset-0 z-[240] flex items-end justify-center sm:items-center">
   <button type="button" aria-label="Close daily routine" tabIndex={-1} onClick={()=>close()} className="absolute inset-0 bg-slate-900/50"/>
   <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={pickerId+"-title"} className={`relative z-10 flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl ${selected?"h-[min(31rem,92dvh)]":""}`}>
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
     {selected&&<button type="button" aria-label="Back to daily routine" onClick={backToOverview} className="flex size-11 shrink-0 items-center justify-center rounded-full border border-slate-200 focus-visible:outline-2 focus-visible:outline-indigo-600"><ChevronLeft size={20} aria-hidden="true"/></button>}
     <div className="min-w-0 flex-1"><p className="text-[10px] font-black uppercase text-indigo-600">毎日の日本語練習</p><h2 id={pickerId+"-title"} className="text-lg font-black text-slate-900">{selected?"Practice Activities":"Daily Japanese Routine"}</h2>{!selected&&statusText&&<p className="text-xs text-slate-500">{statusText}</p>}</div>
     <button type="button" ref={closeRef} onClick={()=>close()} aria-label="Close routine" className="flex size-11 shrink-0 items-center justify-center rounded-full border border-slate-200 focus-visible:outline-2 focus-visible:outline-indigo-600"><X size={20}/></button>
    </div>
    {selected?<div className="flex min-h-0 flex-1 flex-col">
     <div role="tablist" aria-label="Practice skills" className="grid shrink-0 grid-cols-5 gap-1 border-b border-slate-100 px-2 py-3">
      {ACTIVITIES.map(({id,label,short,Icon},i)=><button key={id} type="button" role="tab" id={pickerId+"-tab-"+id} ref={el=>{tabRefs.current[id]=el}} aria-label={label} aria-selected={id===activeSkill} aria-controls={pickerId+"-panel"} tabIndex={id===activeSkill?0:-1} onClick={()=>changeSkill(id)}
       onPointerDown={e=>startDrag(e,id)} onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
       onKeyDown={e=>{let index=i;if(e.key==="ArrowRight")index=(i+1)%ACTIVITIES.length;else if(e.key==="ArrowLeft")index=(i+ACTIVITIES.length-1)%ACTIVITIES.length;else if(e.key==="Home")index=0;else if(e.key==="End")index=ACTIVITIES.length-1;else return;e.preventDefault();cancelDrag();changeSkill(ACTIVITIES[index].id)}}
       className={`flex touch-none select-none min-h-[44px] min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-0.5 py-2 text-[10px] font-bold leading-tight focus-visible:outline-2 focus-visible:outline-indigo-600 ${id===activeSkill?"bg-indigo-600 text-white":"bg-slate-50 text-slate-700"}`}><Icon size={18} aria-hidden="true"/><span className="break-words">{short}</span></button>)}
     </div>
     <div ref={listRef} role="tabpanel" id={pickerId+"-panel"} aria-labelledby={pickerId+"-tab-"+selected.id} className="min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-3 sm:px-5">
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
       {selected.choices.map(({label:choiceLabel,href,hint},i)=><li key={choiceLabel}><Link href={href} prefetch={false} data-practice-choice={i} data-practice-skill={selected.id} onClick={e=>{if((e.detail!==0||(e.nativeEvent as PointerEvent)?.pointerType)&&(dragRef.current||suppressRowClick.current))e.preventDefault()}} onNavigate={()=>close(false)} className={`flex min-h-[44px] items-center justify-between gap-2 px-3 py-2 text-xs focus-visible:outline-2 focus-visible:outline-indigo-600 ${dragIndex===i?"bg-indigo-100 text-indigo-900 ring-2 ring-inset ring-indigo-400":"text-slate-700"}`}><span><span className="block font-bold">{choiceLabel}</span>{hint&&<span className="mt-0.5 block text-slate-500">{hint}</span>}</span><ChevronRight size={14} aria-hidden="true" className="shrink-0 text-slate-400"/></Link></li>)}
      </ul>
     </div>
    </div>:<div className="min-h-0 overflow-y-auto px-5 pb-8">
     <div className="mt-3 flex items-center justify-between gap-2"><span className="text-xs text-slate-500">Counts reset at Singapore midnight.</span>{!editing&&<button type="button" onClick={()=>{setDraft(routine.targets);setActiveSkill(null);setEditing(true)}} className="rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-bold text-indigo-700">Adjust goals</button>}</div>
     <div className="mt-3 space-y-3">{ACTIVITIES.map(({id,label,Icon})=><div key={id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
      <div className="flex items-center gap-2"><Icon size={16} className="text-indigo-600"/><span className="flex-1 text-sm font-bold text-slate-800">{label}</span><span className="text-xs font-bold tabular-nums text-slate-700">{routine.targets[id]?routine.counts[id]+"/"+routine.targets[id]:"Goal off"}</span></div>
      <div className="mt-2">{bar(id)}</div>{showPending&&routine.pending[id]>0&&<p className="mt-1 text-xs text-amber-700">{routine.pending[id]} waiting to be counted</p>}
      {editing?<label className="mt-2 flex items-center gap-2 text-xs text-slate-600">Daily count <input type="number" min={0} max={100} step={1} value={draft[id]} onChange={e=>setDraft(v=>({...v,[id]:Math.max(0,Math.min(100,Math.trunc(Number(e.target.value)||0)))}))} className="w-20 rounded-md border bg-white px-2 py-1"/></label>:<button type="button" ref={el=>{practiceRefs.current[id]=el}} onClick={()=>beginPractice(id)} className="mt-2 flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 text-left text-xs font-bold text-slate-700 focus-visible:outline-2 focus-visible:outline-indigo-600">Practice {label}<ChevronRight size={16} aria-hidden="true"/></button>}
     </div>)}</div>
     {editing&&<div className="mt-4 flex gap-2"><button type="button" disabled={saving} onClick={()=>setEditing(false)} className="flex-1 rounded-xl border p-3 text-xs font-bold">Cancel</button><button type="button" disabled={saving} onClick={()=>void save()} className="flex-1 rounded-xl bg-indigo-600 p-3 text-xs font-black text-white disabled:opacity-50">{saving?"Saving…":"Save goals"}</button></div>}
     {(routine.status==="error"||routine.status==="offline")&&<button type="button" onClick={routine.refresh} className="mt-2 text-xs font-bold text-indigo-700">Try again</button>}
     <p className="mt-3 text-xs text-slate-500">Actual completed activities only. No timers or manual check marks. Your separate ten-pass Study goal stays unchanged.</p>
    </div>}
   </div>
  </div>}
 </section>
}
