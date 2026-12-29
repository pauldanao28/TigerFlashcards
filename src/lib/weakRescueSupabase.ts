import {createScopedReadClient} from "./supabase";
import type {RescueRound} from "./weakRescueProgress";
import type {RescueRoundTransport} from "./weakRescueOutbox";
// Only explicit round finalization/exit or buffered retry calls this adapter;
// never an individual wrong tap. An exact read after idempotent insert proves ACK.
export function createWeakRescueTransport(account:string,token:()=>Promise<string>,isCurrent:()=>boolean,signal:AbortSignal):RescueRoundTransport{
 const ensure=()=>{if(!isCurrent()||signal.aborted)throw new DOMException("Account changed","AbortError");};
 const client=createScopedReadClient(async()=>{ensure();const value=await token();ensure();return value;});
 return {
  async writeAndRead(rows){
   ensure();if(!rows.length||rows.length>10)throw Error("Invalid rescue batch");
   const {error}=await client.from("weak_rescue_rounds").upsert(rows.map(row=>({...row,user_id:account})),{onConflict:"user_id,round_id",ignoreDuplicates:true}).abortSignal(signal);
   ensure();if(error)throw error;
   const {data,error:readError}=await client.from("weak_rescue_rounds").select("round_id,study_date,completed_card_ids,wrong_pairs").eq("user_id",account).in("round_id",rows.map(r=>r.round_id)).abortSignal(signal);
   ensure();if(readError)throw readError;
   return (data??[]) as RescueRound[];
  }
 };
}
