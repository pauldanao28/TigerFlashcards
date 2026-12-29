import { createScopedReadClient } from "./supabase";
import { settleBeforeAbort } from "./cardsCriticalRead";
import { assertRoutineRemoteDay, normalizeMinutes, type RemoteDay, type SettingsRemote } from "./routineSyncModel";
import type { RoutineSyncApi } from "./routineSyncCoordinator";
export function createRoutineSyncTransport(account:string,token:()=>Promise<string>,isCurrent:()=>boolean,signal:AbortSignal,requestTimeoutMs=10_000):RoutineSyncApi{
  const ensure=()=>{if(!isCurrent()||signal.aborted)throw new DOMException("Account changed","AbortError");};
  // Each operation owns a deadline composed with the account lifetime. Race
  // the entire setup/fetch (not just fetch abort): even a non-settling SDK
  // thenable/token cannot keep the coordinator flight occupied indefinitely.
  async function operation<T>(run:(client:ReturnType<typeof createScopedReadClient>,opSignal:AbortSignal)=>Promise<T>):Promise<T>{
    ensure();const op=new AbortController(),cancel=()=>op.abort();
    signal.addEventListener("abort",cancel,{once:true});if(signal.aborted)cancel();
    const timer=setTimeout(cancel,requestTimeoutMs);
    const assertOp=()=>{ensure();if(op.signal.aborted)throw new DOMException("Routine request cancelled","AbortError");};
    const work=Promise.resolve().then(async()=>{
      assertOp();
      const client=createScopedReadClient(async()=>{assertOp();const value=await token();assertOp();return value;});
      const result=await run(client,op.signal);assertOp();return result;
    });
    void work.catch(()=>{}); // also observe late rejection after cancellation
    try{return await settleBeforeAbort(work,op.signal)}
    catch(error){if(op.signal.aborted)throw Error("Routine request timed out or was cancelled");throw error}
    finally{clearTimeout(timer);signal.removeEventListener("abort",cancel);op.abort();}
  }
  const dayRow=(day:string,value:unknown):RemoteDay|null=>{
    if(value==null)return null;
    assertRoutineRemoteDay(day,value,Date.now());return value;
  };
  const settingsRow=(value:unknown):SettingsRemote|null=>{
    if(value==null)return null;const row=value as {revision:number};
    const minutes=normalizeMinutes(row);
    if(!minutes||!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("Invalid routine plan response");
    return {revision:row.revision,minutes};
  };
  const settingsColumns="revision,vocabulary,grammar,reading,listening,speaking";
  return {
    readDay(day){return operation(async(client,opSignal)=>{
      const {data,error}=await client.from("routine_sync_days").select("revision,sessions").eq("user_id",account).eq("study_date",day).abortSignal(opSignal).maybeSingle();if(error)throw error;return dayRow(day,data);
    })},
    writeDay(day,expected,sessions){return operation(async(client,opSignal)=>{
      const payload={revision:(expected??0)+1,sessions};
      const query=expected===null?client.from("routine_sync_days").insert({user_id:account,study_date:day,...payload}):client.from("routine_sync_days").update(payload).eq("user_id",account).eq("study_date",day).eq("revision",expected);
      const {data,error}=await query.select("revision,sessions").abortSignal(opSignal).maybeSingle();
      if(error){if(error.code==="23505")return null;throw error;}return dayRow(day,data);
    })},
    readSettings(){return operation(async(client,opSignal)=>{
      const {data,error}=await client.from("routine_sync_settings").select(settingsColumns).eq("user_id",account).abortSignal(opSignal).maybeSingle();if(error)throw error;return settingsRow(data);
    })},
    writeSettings(expected,minutes){return operation(async(client,opSignal)=>{
      const payload={revision:(expected??0)+1,...minutes};
      const query=expected===null?client.from("routine_sync_settings").insert({user_id:account,...payload}):client.from("routine_sync_settings").update(payload).eq("user_id",account).eq("revision",expected);
      const {data,error}=await query.select(settingsColumns).abortSignal(opSignal).maybeSingle();if(error){if(error.code==="23505")return null;throw error;}return settingsRow(data);
    })},
  };
}
