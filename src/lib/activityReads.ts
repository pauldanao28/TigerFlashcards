import {supabase} from "./supabase";
import {createActivityReadCache,activityKey,sgActivityDay} from "./activityReadCache";
export const WEAK_WORDS_UPDATED="flashkado:weak-words-updated";
export const PENDING_WORDS_UPDATED="flashkado:pending-words-updated";
export const EXPLAINED_LINES_UPDATED="flashkado:explained-lines-updated";
type StruggleRow={card_id:string;fail_count:number;reflex_fail_count:number|null};
export type DailyStruggleDetail={card_id:string;fail_count:number;reflex_fail_count:number;japanese:string;reading:string;english:string;jlpt_level:string|null;partOfSpeech:string|null};
export type DailyExplainedLine={source:"reader"|"watch";line_text:string;source_title:string|null;explain_count:number};
const weakCount=createActivityReadCache<number>(),weakRows=createActivityReadCache<StruggleRow[]>(),pendingCount=createActivityReadCache<number>();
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
export function signalWeakWordsMutation(userId:string,day=sgActivityDay()){
  weakCount.invalidate(key(userId,day));weakRows.invalidate(key(userId,day));struggleDetails.invalidate(key(userId,day));
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(WEAK_WORDS_UPDATED,{detail:{userId,day}}));
}
export function signalPendingWordsMutation(userId:string){
  pendingCount.invalidate(userId);
  if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(PENDING_WORDS_UPDATED,{detail:{userId}}));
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
export function readPendingCount(userId:string){
  // Short TTL also catches mutations from existing older screens/other tabs.
  return pendingCount.read(userId,3000,()=>scoped(userId,async()=>{
    const {data,error}=await supabase.from("profiles").select("pending_words").eq("id",userId).abortSignal(AbortSignal.timeout(10000)).maybeSingle();
    if(error||!data)throw error??Error("Pending profile unavailable");return (data.pending_words??[]).length;
  }));
}
export function invalidateStreak(userId:string){streak.invalidate(key(userId));}
export function invalidateBadges(userId:string){badges.invalidate(key(userId));}
export function reconcileStreakCached(userId:string,force=false){
  if(force)invalidateStreak(userId);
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
