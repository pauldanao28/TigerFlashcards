import {supabase} from "./supabase";
import {invalidateRescueProgress} from "./weakRescueClient";
import {createActivityReadCache,activityKey,sgActivityDay} from "./activityReadCache";
export const WEAK_WORDS_UPDATED="flashkado:weak-words-updated";
export const EXPLAINED_LINES_UPDATED="flashkado:explained-lines-updated";
export const STUDY_STREAK_CONFIRMED="flashkado:study-streak-confirmed";
export const STUDY_STREAK_PENDING="flashkado:study-streak-pending";
const pendingStreakDays=new Map<string,string>();
const pendingStreakKey=(userId:string,day:string)=>`flashkado-streak-pending-${userId}-${day}`;
export function isStudyStreakPending(userId:string,day=sgActivityDay()):boolean {
  if(day!==sgActivityDay())return false;
  if(pendingStreakDays.get(userId)===day)return true;
  try{return localStorage.getItem(pendingStreakKey(userId,day))==="1";}catch{return false;}
}
export function signalPendingStudyStreak(userId:string,day:string){
  if(day!==sgActivityDay()||isStudyStreakPending(userId,day))return;
  pendingStreakDays.set(userId,day);
  try{localStorage.setItem(pendingStreakKey(userId,day),"1");}catch{}
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(STUDY_STREAK_PENDING,{detail:{userId,day}}));
}
export type ConfirmedStudyStreak={userId:string;day:string;count:number};
// A generic reconciliation can return a valid prior-day count. It must never
// clear a newly pending today marker without explicit same-day credit evidence.
export function signalConfirmedStudyStreak(userId:string,day:string,count:number,todayCredited=false):boolean {
  if(day!==sgActivityDay()||!Number.isInteger(count)||count<0||(todayCredited&&count<1))return false;
  if(isStudyStreakPending(userId,day)&&!todayCredited)return false;
  if(todayCredited){
    pendingStreakDays.delete(userId);
    try{localStorage.removeItem(pendingStreakKey(userId,day));}catch{}
  }
  invalidateStreak(userId);
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent<ConfirmedStudyStreak>(STUDY_STREAK_CONFIRMED,{detail:{userId,day,count}}));
  return true;
}
type StruggleRow={card_id:string;fail_count:number;reflex_fail_count:number|null};
export type DailyStruggleDetail={card_id:string;fail_count:number;reflex_fail_count:number;japanese:string;reading:string;english:string;jlpt_level:string|null;partOfSpeech:string|null};
export type DailyExplainedLine={source:"reader"|"watch";line_text:string;source_title:string|null;explain_count:number};
const weakCount=createActivityReadCache<number>(),weakRows=createActivityReadCache<StruggleRow[]>();
const struggleDetails=createActivityReadCache<DailyStruggleDetail[]>(),explainedLines=createActivityReadCache<DailyExplainedLine[]>();
const streak=createActivityReadCache<number>(),badges=createActivityReadCache<true>();
const awarded=new Map<string,Set<string>>();
const key=(userId:string,day=sgActivityDay())=>activityKey(userId,day);
async function assertAccount(userId:string){
  const {data,error}=await supabase.auth.getSession();
  if(error||data.session?.user.id!==userId)throw new DOMException("Account changed","AbortError");
}
async function scoped<T>(userId:string,load:()=>Promise<T>):Promise<T>{
  await assertAccount(userId);const value=await load();await assertAccount(userId);return value;
}
export function signalWeakWordsMutation(userId:string,day=sgActivityDay(),rescuePoolChanged=true){
  if(rescuePoolChanged)invalidateRescueProgress(userId,day);weakCount.invalidate(key(userId,day));weakRows.invalidate(key(userId,day));struggleDetails.invalidate(key(userId,day));
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(WEAK_WORDS_UPDATED,{detail:{userId,day}}));
}
export function signalExplainedLinesMutation(userId:string){
  explainedLines.invalidate(key(userId));
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(EXPLAINED_LINES_UPDATED,{detail:{userId,day:sgActivityDay()}}));
}
export function readWeakCount(userId:string,day=sgActivityDay()){
  return weakCount.read(key(userId,day),10000,()=>scoped(userId,async()=>{
    const {data,error}=await supabase.rpc("count_weak_words",{p_today:day}).abortSignal(AbortSignal.timeout(10000));
    if(error||typeof data!=="number")throw error??Error("Invalid weak count");return data;
  }));
}
function readWeakRows(userId:string,day:string){
  return weakRows.read(key(userId,day),3000,()=>scoped(userId,async()=>{
    const {data,error}=await supabase.from("daily_struggles").select("card_id, fail_count, reflex_fail_count").eq("user_id",userId).eq("struggle_date",day).gte("fail_count",3).is("cleared_at",null).order("fail_count",{ascending:false}).abortSignal(AbortSignal.timeout(10000));
    if(error)throw error;return (data??[]) as StruggleRow[];
  }));
}
export async function readWeakIds(userId:string,day=sgActivityDay()){
  return (await readWeakRows(userId,day)).map(row=>row.card_id);
}
export function readDailyStruggleDetails(userId:string,day=sgActivityDay()){
  return struggleDetails.read(key(userId,day),2000,()=>scoped(userId,async()=>{
    const rows=await readWeakRows(userId,day);
    if(!rows.length)return [];
    const {data,error}=await supabase.from("master_cards").select("id, japanese, reading, english, jlpt_level, partOfSpeech").in("id",rows.map(row=>row.card_id)).abortSignal(AbortSignal.timeout(10000));
    if(error)throw error;
    const cards=new Map((data??[]).map(card=>[card.id,card] as const));
    return rows.flatMap(row=>{const card=cards.get(row.card_id);return card?[{card_id:row.card_id,fail_count:row.fail_count,reflex_fail_count:row.reflex_fail_count??0,japanese:card.japanese,reading:card.reading,english:card.english,jlpt_level:card.jlpt_level,partOfSpeech:card.partOfSpeech}]:[];});
  }));
}
export function readDailyExplainedLines(userId:string,day=sgActivityDay()){
  return explainedLines.read(key(userId,day),2000,()=>scoped(userId,async()=>{
    const {data,error}=await supabase.from("daily_explained_lines").select("source, line_text, source_title, explain_count").eq("user_id",userId).eq("explain_date",day).order("first_explained_at",{ascending:true}).abortSignal(AbortSignal.timeout(10000));
    if(error)throw error;return (data??[]) as DailyExplainedLine[];
  }));
}
export function invalidateStreak(userId:string){streak.invalidate(key(userId));}
export function invalidateBadges(userId:string){badges.invalidate(key(userId));}
export function peekReconciledStreak(userId:string){return streak.peekFresh(key(userId),60000);}
export function reconcileStreakCached(userId:string,force=false,observed?:number){
  const cached=peekReconciledStreak(userId);
  if(force||observed!==undefined&&cached!==undefined&&observed!==cached)invalidateStreak(userId);
  return streak.read(key(userId),60000,()=>scoped(userId,async()=>{
    const {data,error}=await supabase.rpc("reconcile_study_streak").abortSignal(AbortSignal.timeout(12000));
    if(error||typeof data!=="number"||!Number.isFinite(data)||data<0)throw error??Error("Invalid streak response");return data;
  }));
}
export async function checkBadgesCached(userId:string,force=false){
  if(force)invalidateBadges(userId);
  await badges.read(key(userId),30000,async()=>{
    const rows=await scoped(userId,async()=>{
    const {data,error}=await supabase.rpc("check_and_award_badges").abortSignal(AbortSignal.timeout(12000));
    if(error)throw error;return data??[];});
    // Even non-visual Cards checks can award badges. Hold discovered keys until
    // an active same-account Study/Home consumer claims them once.
    const pending=awarded.get(userId)??new Set<string>();
    for(const row of rows){if(typeof row.badge_key==="string")pending.add(row.badge_key);}
    awarded.set(userId,pending);return true as const;
  });
}
export function takeAwardedBadges(userId:string):string[]{
  const value=[...(awarded.get(userId)??[])];awarded.delete(userId);return value;
}
