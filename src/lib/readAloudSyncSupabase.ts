import {supabase} from "./supabase";
import type {SyncTransport} from "./readAloudSyncTransport";
const TABLE="read_aloud_sync_state";
const timeoutMs=12000;
// Existing authenticated client only. Caller supplies account generation and
// revocation signal. RLS is the authorization boundary; client checks prevent
// accidental old-account dispatch even with a newly swapped auth session.
export function createReadAloudSupabaseTransport(userId:string,isCurrent:()=>boolean,revoked:AbortSignal):SyncTransport{
  async function call<T>(run:(signal:AbortSignal)=>PromiseLike<T>):Promise<T>{
    const guard=()=>{if(revoked.aborted||!isCurrent())throw new DOMException("Account changed","AbortError");};
    guard();
    const {data,error}=await supabase.auth.getSession();
    guard();
    if(error||data.session?.user.id!==userId)throw Error("Current account unavailable");
    const controller=new AbortController(),abort=()=>controller.abort();
    revoked.addEventListener("abort",abort,{once:true});
    const timer=setTimeout(abort,timeoutMs);
    try{
      guard();
      const result=await run(controller.signal);
      guard();
      if(controller.signal.aborted)throw new DOMException("Sync request timed out","AbortError");
      return result;
    }finally{clearTimeout(timer);revoked.removeEventListener("abort",abort);}
  }
  return {
    async read(){
      const r=await call(signal=>supabase.from(TABLE).select("revision,schema_version,state").eq("user_id",userId).abortSignal(signal).maybeSingle());
      if(r.error)throw Error("Read Aloud sync read failed");return r.data;
    },
    async insert(state){
      const r=await call(signal=>supabase.from(TABLE).insert({user_id:userId,schema_version:1,revision:1,state}).select("revision").abortSignal(signal).single());
      if(r.error?.code==="23505")return null;
      if(r.error||!r.data)throw Error("Read Aloud sync insert not confirmed");
      return r.data.revision;
    },
    async update(revision,state){
      const r=await call(signal=>supabase.from(TABLE).update({revision:revision+1,state}).eq("user_id",userId).eq("revision",revision).select("revision").abortSignal(signal).maybeSingle());
      if(r.error)throw Error("Read Aloud sync update not confirmed");
      return r.data?.revision??null;
    }
  };
}
