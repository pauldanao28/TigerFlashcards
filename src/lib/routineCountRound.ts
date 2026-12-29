// An answered unit belongs to the generated round and slot, not the calendar day.
// A round is created only after the existing quiz/game successfully loads.
// The same slot cannot be credited to two directions or retried as a new completion.
import {countDay,type CompletionSource} from "./routineCountModel";
import {recordRoutineCompletion,routineCountAccountIsCurrent} from "./routineCountClient";
export type RoutineRound={account:string;id:string;answered:Set<number>};
export function startRoutineRound(account:string):RoutineRound|null{
 if(!account||typeof crypto==="undefined"||typeof crypto.randomUUID!=="function")return null;
 return {account,id:crypto.randomUUID(),answered:new Set()};
}
export function claimRoutineRound(round:RoutineRound|null,account:string,index:number,source:CompletionSource,day=countDay()){
 if(!round||round.account!==account||!Number.isSafeInteger(index)||index<0||round.answered.has(index))return null;
 round.answered.add(index);
 return {account,source,unit_id:round.id+":"+index,study_date:day};
}
export function completeRoutineRound(round:RoutineRound|null,account:string,index:number,source:CompletionSource){
 if(!routineCountAccountIsCurrent(account))return false;
 const unit=claimRoutineRound(round,account,index,source);
 if(!unit)return false;
 // recordRoutineCompletion retains the exact immutable unit synchronously
 // in the recovery journal before its asynchronous IDB attempt. Retrying
 // sync later never needs to replay a grade or re-open this quiz slot.
 void recordRoutineCompletion(unit.account,unit.source,unit.unit_id,unit.study_date);
 return true;
}
