import {countDay,countReceipt,type CompletionSource,type CountReceipt} from "./routineCountModel";
import {countIdb} from "./routineCountIdb";
export const COUNT_SOURCE_UPDATED="flashkado:count-source-updated";
export const COUNT_SOURCE_ERROR="flashkado:count-source-error";
let sessionAccount:string|null=null;
export function bindCountAccount(account:string|null){sessionAccount=account;}
export function countSourceChanged(account:string){if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(COUNT_SOURCE_UPDATED,{detail:{account}}));}
export async function recordRoutineCompletion(account:string,source:CompletionSource,unitId:string,day=countDay()){
 if(!account||account!==sessionAccount)return false;
 try{
  const receipt=countReceipt(source,unitId,day);
  const added=await countIdb(account).record(receipt);
  if(added&&account===sessionAccount)countSourceChanged(account);return added;
 }catch(error){if(account===sessionAccount&&typeof window!=="undefined")window.dispatchEvent(new CustomEvent(COUNT_SOURCE_ERROR,{detail:{account,message:error instanceof Error?error.message:"Cannot save count"}}));return false;}
}
export function sameReceipt(a:CountReceipt,b:CountReceipt){return a.source===b.source&&a.unit_id===b.unit_id;}
