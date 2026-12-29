// Use only the existing authenticated session for the Cards read lane.
// Keep the token in memory; never fall back to an anonymous request.
export type ReadSession = {user:{id:string};access_token:string;expires_at?:number|null};
export function scopedReadToken(session:ReadSession|null,userId:string,nowMs=Date.now()):string {
 if(!userId||!session||session.user.id!==userId||!session.access_token)throw new Error("Your session is not ready. Please retry Cards.");
 if(session.expires_at!=null&&session.expires_at*1000<=nowMs)throw new Error("Your session is refreshing. Please retry Cards.");
 return session.access_token;
}
// AbortSignal cancels fetch but a pre-fetch auth lock or stalled thenable may
// never settle. Race the whole operation, including any asynchronous setup.
export function settleBeforeAbort<T>(operation:PromiseLike<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new Error("Cards request timed out."));return;}
  const stop=()=>{signal.removeEventListener("abort",stop);reject(new Error("Cards request timed out or was cancelled."));};
  signal.addEventListener("abort",stop,{once:true});
  Promise.resolve(operation).then(value=>{signal.removeEventListener("abort",stop);resolve(value)},error=>{signal.removeEventListener("abort",stop);reject(error)});
 });
}
