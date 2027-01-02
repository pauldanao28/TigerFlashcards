"use client";

import {useEffect,useRef,useState} from "react";
import {ChevronLeft,ChevronRight} from "lucide-react";
import {useRoutineCount} from "@/context/RoutineCountContext";
import {createScopedReadClient,supabase} from "@/lib/supabase";
import {scopedReadToken,settleBeforeAbort} from "@/lib/cardsCriticalRead";
import {dailyRecorded,FIRST_FULL_SKILL_DAY,HISTORY_SKILLS,historyDays,parseDailyRows,parseSkillHistory,resolveHistorySelection,shiftHistoryDay,type DailyRead,type DailyRows,type HistoryCounts} from "@/lib/dailyLearningHistory";

const dayFormat=new Intl.DateTimeFormat("en-SG",{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"});
const shortFormat=new Intl.DateTimeFormat("en-SG",{day:"numeric",month:"short",timeZone:"UTC"});
const waiting:DailyRead<never>={status:"loading"};

// One read lane per modal/account. No local or server writes, no fallback to anon.
function makeHistoryLane(account:string){
  const lifetime=new AbortController();
  const {data:{subscription}}=supabase.auth.onAuthStateChange((event,session)=>{
    if(event==="INITIAL_SESSION"&&!session)return;
    if(event==="SIGNED_OUT"||event==="PASSWORD_RECOVERY"||session?.user.id!==account)lifetime.abort();
  });
  async function read<T>(run:(client:ReturnType<typeof createScopedReadClient>,signal:AbortSignal)=>Promise<T>){
    const op=new AbortController(),stop=()=>op.abort();
    lifetime.signal.addEventListener("abort",stop,{once:true});
    if(lifetime.signal.aborted)stop();
    const timeout=setTimeout(stop,10000),signal=op.signal;
    const verify=()=>{if(signal.aborted)throw Error("History read expired")};
    try{return await settleBeforeAbort((async()=>{
      verify();const before=await supabase.auth.getSession();verify();
      if(before.error)throw before.error;
      const token=scopedReadToken(before.data.session,account);
      const client=createScopedReadClient(async()=>{verify();return token});
      const result=await run(client,signal);
      verify();const after=await supabase.auth.getSession();verify();
      if(after.error)throw after.error;
      scopedReadToken(after.data.session,account);
      return result;
    })(),signal)}finally{clearTimeout(timeout);lifetime.signal.removeEventListener("abort",stop);op.abort()}
  }
  return {
    close(){lifetime.abort();subscription.unsubscribe()},
    mastery(days:string[]){return read(async(client,signal)=>{
      const {data,error}=await client.from("user_mastery_counts").select("mastery_date,count")
        .eq("user_id",account).gte("mastery_date",days[13]).lte("mastery_date",days[0])
        .limit(14).abortSignal(signal);
      if(error)throw error;
      return parseDailyRows(data,"mastery_date",days);
    })},
    skills(day:string){return read(async(client,signal)=>{
      const {data,error}=await client.rpc("routine_count_summary",{p_day:day}).abortSignal(signal).maybeSingle();
      if(error)throw error;
      return parseSkillHistory(data);
    })}
  };
}

function display(read:DailyRead<DailyRows>,day:string){
  if(read.status==="loading")return "Loading…";
  if(read.status==="error")return "Unavailable";
  return dailyRecorded(read,day)?.toLocaleString("en-SG")??"—";
}

export default function DailyLearningGains({account,today,selection,onSelection,visible,reviews}:{
  account:string;today:string;selection:string|null;onSelection:(day:string|null)=>void;visible:boolean;reviews:DailyRead<DailyRows>;
}){
  const routine=useRoutineCount();
  const selected=resolveHistorySelection(selection,today);
  const select=(day:string)=>onSelection(day===today?null:day);
  const days=historyDays(today);
  const [mastery,setMastery]=useState<DailyRead<DailyRows>>(waiting);
  const [skills,setSkills]=useState<Record<string,DailyRead<HistoryCounts>>>({});
  const lane=useRef<ReturnType<typeof makeHistoryLane>|null>(null);
  const attempted=useRef(new Set<string>());
  // Keyed by parent history run; a new day/account resets old read lanes.
  useEffect(()=>{
    let current:ReturnType<typeof makeHistoryLane>;
    try{current=makeHistoryLane(account)}catch{setMastery({status:"error"});return}
    lane.current=current;
    let alive=true;
    void current.mastery(historyDays(today)).then(data=>{
      if(alive)setMastery({status:"ready",data});
    },()=>{if(alive)setMastery({status:"error"})});
    return ()=>{alive=false;attempted.current.clear();current.close();if(lane.current===current)lane.current=null};
  },[account,today]);
  useEffect(()=>{
    // Today already has a provider; pre-release dates have unknown receipt coverage.
    if(!visible||selected===today||selected<FIRST_FULL_SKILL_DAY||attempted.current.has(selected))return;
    if(!lane.current){setSkills(previous=>({...previous,[selected]:{status:"error"}}));return}
    const current=lane.current;
    attempted.current.add(selected);const day=selected;
    setSkills(previous=>({...previous,[day]:waiting}));
    void current.skills(day).then(data=>{
      if(lane.current===current)setSkills(previous=>({...previous,[day]:{status:"ready",data}}));
    },()=>{if(lane.current===current)setSkills(previous=>({...previous,[day]:{status:"error"}}))});
  },[visible,selected,today,account]);

  const historical=selected!==today;
  const beforeCoverage=selected<FIRST_FULL_SKILL_DAY;
  const todayScoped=routine.account===account&&routine.day===selected;
  const skillRead=skills[selected]??waiting;
  const confirmedToday=todayScoped&&routine.status==="synced";
  const counts=beforeCoverage?null:historical?(skillRead.status==="ready"?skillRead.data:null):
    confirmedToday?routine.counts:null;
  const skillStatus=beforeCoverage?"Skill history is not available before 31 Dec 2026.":
    historical?(skillRead.status==="loading"?"Loading recorded activities…":skillRead.status==="error"?"Activity history unavailable.":""):
    !todayScoped||routine.status==="loading"?"Loading today's recorded activities…":
    routine.status==="pending"?"Activities are syncing; confirmed totals are not yet available.":
    routine.status==="offline"?"Offline — today's confirmed totals are unavailable.":
    routine.status==="error"?"Today's activity totals are unavailable.":"";
  return <section hidden={!visible} aria-label="Daily learning gains" className="space-y-4">
    <div className="flex items-center justify-between gap-2">
      <button type="button" aria-label="Previous day" disabled={selected===days[13]} onClick={()=>select(shiftHistoryDay(days,selected,1))} className="p-2 rounded-xl bg-slate-100 text-slate-700 disabled:opacity-30"><ChevronLeft size={18}/></button>
      <h4 className="text-sm font-black text-slate-800 text-center">{selected===today?"Today · ":""}{dayFormat.format(new Date(selected+"T00:00:00Z"))}</h4>
      <button type="button" aria-label="Next day" disabled={selected===today} onClick={()=>select(shiftHistoryDay(days,selected,-1))} className="p-2 rounded-xl bg-slate-100 text-slate-700 disabled:opacity-30"><ChevronRight size={18}/></button>
    </div>
    <div className="grid grid-cols-7 gap-1" aria-label="Last 14 Singapore days">
      {[...days].reverse().map(day=><button type="button" key={day} aria-pressed={day===selected} aria-label={dayFormat.format(new Date(day+"T00:00:00Z"))}
        onClick={()=>select(day)} className={`min-h-10 rounded-xl text-[10px] leading-tight font-bold px-0.5 ${day===selected?"bg-indigo-600 text-white":"bg-slate-100 text-slate-600"}`}>{shortFormat.format(new Date(day+"T00:00:00Z"))}</button>)}
    </div>
    <div className="grid grid-cols-2 gap-2">
      <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500 font-bold">Reviews recorded</p><p className="font-black text-lg text-indigo-700 tabular-nums">{display(reviews,selected)}</p><p className="text-[10px] text-slate-500">Review attempts, not unique cards.</p></div>
      <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xs text-slate-500 font-bold">Mastery gains recorded</p><p className="font-black text-lg text-emerald-700 tabular-nums">{display(mastery,selected)}</p><p className="text-[10px] text-slate-500">Includes recorded “I Know” gains; not net mastery.</p></div>
    </div>
    <p className="text-[11px] text-slate-500">— means no recorded daily total. Unsynced reviews/gains may not appear. Start/end mastery snapshots are unavailable; gains can include re-mastered cards.</p>
    <div className="rounded-2xl border border-slate-100 p-3">
      <h5 className="text-sm font-black text-slate-800 mb-2">Recorded skill activities</h5>
      {skillStatus&&<p role="status" className="text-xs text-slate-500 mb-2">{skillStatus}</p>}
      <ul className="space-y-2">
        {HISTORY_SKILLS.map(skill=><li key={skill} className="flex justify-between text-xs font-semibold text-slate-600"><span className="capitalize">{skill}</span><span className="font-black tabular-nums text-slate-800">{counts?counts[skill].toLocaleString("en-SG"):"—"}</span></li>)}
      </ul>
      <p className="text-[11px] text-slate-500 mt-3">Recorded completions only. Unsynced or older-device activities may not appear yet; these counts are not mastery gains.</p>
    </div>
  </section>
}
