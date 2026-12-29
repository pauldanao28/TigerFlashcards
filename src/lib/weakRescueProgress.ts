import {studyGoalDay} from "./dailyStudyGoal";
export const MAX_RESCUE_ROUND=10;
export const MAX_RESCUE_CHOICE=200;
export type WrongPair={card_id:string;choice:string};
export type RescueRound={round_id:string;study_date:string;completed_card_ids:string[];wrong_pairs:WrongPair[]};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unique=(ids:readonly string[])=>[...new Set(ids)];
export function normalizeRescueChoice(choice:string):string|null{
  const value=choice.trim().replace(/\s+/g," ");
  return value.length>0&&value.length<=MAX_RESCUE_CHOICE?value:null;
}
export function finalizeRescueRound(id:string,startedAt:number,answered:readonly {cardId:string;wrongChoice?:string}[],finished:boolean):RescueRound|null{
  if(!uuid.test(id)||!Number.isFinite(startedAt)||answered.length>MAX_RESCUE_ROUND||answered.some(x=>!uuid.test(x.cardId)))return null;
  const seen=new Set<string>(),wrong_pairs:WrongPair[]=[],completed_card_ids:string[]=[];
  for(const a of answered){
    if(seen.has(a.cardId))continue;seen.add(a.cardId);
    if(finished)completed_card_ids.push(a.cardId);
    const choice=a.wrongChoice===undefined?null:normalizeRescueChoice(a.wrongChoice);
    if(choice)wrong_pairs.push({card_id:a.cardId,choice});
  }
  if(!completed_card_ids.length&&!wrong_pairs.length)return null;
  return {round_id:id,study_date:studyGoalDay(startedAt),completed_card_ids,wrong_pairs};
}
export function rescueProgress(eligible:readonly string[],confirmed:readonly string[],pending:readonly string[]=[]){
  const done=unique(confirmed),local=unique([...done,...pending]),total=unique([...eligible,...done,...pending]);
  return {total:total.length,confirmed:done.length,practised:local.length,pending:local.length-done.length,remaining:total.filter(id=>!local.includes(id)),percent:total.length?Math.floor(local.length/total.length*100):0};
}
export function recurringRescuePairs(rounds:readonly RescueRound[],today:string,valid:ReadonlySet<string>){
  const cutoff=studyGoalDay(Date.parse(today+"T00:00:00+08:00")-29*86400000);
  const ids=new Set<string>(),pairs=new Map<string,{card_id:string;choice:string;attempts:number;last_day:string}>();
  for(const round of rounds){
    if(ids.has(round.round_id)||round.study_date<cutoff||round.study_date>today)continue;ids.add(round.round_id);
    for(const p of round.wrong_pairs){
      if(!valid.has(p.card_id))continue;
      const key=JSON.stringify([p.card_id,p.choice]),old=pairs.get(key);
      pairs.set(key,{...p,attempts:(old?.attempts??0)+1,last_day:old&&old.last_day>round.study_date?old.last_day:round.study_date});
    }
  }
  return [...pairs.values()].filter(p=>p.attempts>=2).sort((a,b)=>b.attempts-a.attempts||b.last_day.localeCompare(a.last_day)||a.card_id.localeCompare(b.card_id)||a.choice.localeCompare(b.choice)).slice(0,12);
}
