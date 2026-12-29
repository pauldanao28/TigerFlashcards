import { createScopedReadClient } from "./supabase";
import { normalizeMinutes, strictRoutineUnion, type RemoteDay, type SettingsRemote } from "./routineSyncModel";
import type { RoutineSyncApi } from "./routineSyncCoordinator";
export function createRoutineSyncTransport(account:string,token:()=>Promise<string>,isCurrent:()=>boolean,signal:AbortSignal):RoutineSyncApi{
  const ensure=()=>{if(!isCurrent()||signal.aborted)throw new DOMException("Account changed","AbortError");};
  const client=createScopedReadClient(async()=>{ensure();const value=await token();ensure();return value;});
  const dayRow=(day:string,value:unknown):RemoteDay|null=>{
    if(value==null)return null;
    const row=value as {revision:number;sessions:unknown};
    if(!Number.isSafeInteger(row.revision)||row.revision<1||!Array.isArray(row.sessions))throw Error("Invalid routine day response");
    return {revision:row.revision,sessions:strictRoutineUnion(day,row.sessions)};
  };
  const settingsRow=(value:unknown):SettingsRemote|null=>{
    if(value==null)return null;const row=value as {revision:number};
    const minutes=normalizeMinutes(row);
    if(!minutes||!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("Invalid routine plan response");
    return {revision:row.revision,minutes};
  };
  const settingsColumns="revision,vocabulary,grammar,reading,listening,speaking";
  return {
    async readDay(day){
      ensure();const {data,error}=await client.from("routine_sync_days").select("revision,sessions").eq("user_id",account).eq("study_date",day).abortSignal(signal).maybeSingle();ensure();if(error)throw error;return dayRow(day,data);
    },
    async writeDay(day,expected,sessions){
      ensure();const payload={revision:(expected??0)+1,sessions};
      const query=expected===null?client.from("routine_sync_days").insert({user_id:account,study_date:day,...payload}):client.from("routine_sync_days").update(payload).eq("user_id",account).eq("study_date",day).eq("revision",expected);
      const {data,error}=await query.select("revision,sessions").abortSignal(signal).maybeSingle();ensure();
      if(error){if(error.code==="23505")return null;throw error;}return dayRow(day,data);
    },
    async readSettings(){
      ensure();const {data,error}=await client.from("routine_sync_settings").select(settingsColumns).eq("user_id",account).abortSignal(signal).maybeSingle();ensure();if(error)throw error;return settingsRow(data);
    },
    async writeSettings(expected,minutes){
      ensure();const payload={revision:(expected??0)+1,...minutes};
      const query=expected===null?client.from("routine_sync_settings").insert({user_id:account,...payload}):client.from("routine_sync_settings").update(payload).eq("user_id",account).eq("revision",expected);
      const {data,error}=await query.select(settingsColumns).abortSignal(signal).maybeSingle();ensure();if(error){if(error.code==="23505")return null;throw error;}return settingsRow(data);
    },
  };
}
