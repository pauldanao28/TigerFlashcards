// Ten-pass Study goal derives from immutable review events, not scores or device counters.
export const DAILY_STUDY_GOAL=10;
export function studyGoalDay(ms=Date.now()):string{return new Date(ms+8*3600_000).toISOString().slice(0,10);}
export function studyGoalBounds(day:string){
 const start=Date.parse(day+"T00:00:00+08:00");return {start:new Date(start).toISOString(),end:new Date(start+86400_000).toISOString()};
}
export function canonicalStudyEventId(row:{id:number|string;client_event_id?:string|null}):string{
 return row.client_event_id??"legacy:"+String(row.id);
}
type Review={id:string;passed:boolean;reviewedAt:string};
export function studyGoalIds(values:unknown[]):string[]{return [...new Set(values.filter((v):v is string=>typeof v==="string"&&v.length>0&&v.length<=64))].slice(0,DAILY_STUDY_GOAL);}
export function studyGoalProgress(day:string,confirmed:readonly string[],queue:readonly Review[]){
 const pending=queue.filter(e=>e.passed&&Number.isFinite(Date.parse(e.reviewedAt))&&studyGoalDay(Date.parse(e.reviewedAt))===day).map(e=>e.id);
 const ids=studyGoalIds([...confirmed,...pending]),known=studyGoalIds([...confirmed]);return {count:ids.length,confirmed:known.length,pending:ids.length>known.length};
}
const cacheKey=(account:string)=>"flashkado_goal_event_ids_v1_"+account;
export function readStudyGoalIds(account:string,day:string):string[]{try{const x=JSON.parse(localStorage.getItem(cacheKey(account))||"null");return x?.day===day&&Array.isArray(x.ids)?studyGoalIds(x.ids):[];}catch{return [];}}
export function rememberStudyGoalIds(account:string,day:string,ids:readonly string[]):string[]{
 const prior=readStudyGoalIds(account,day),merged=studyGoalIds([...prior,...ids]);
 // A late ACK for yesterday cannot overwrite today's tiny cache.
 if(day===studyGoalDay()&&merged.length!==prior.length)try{localStorage.setItem(cacheKey(account),JSON.stringify({day,ids:merged}));}catch{}
 return merged;
}
