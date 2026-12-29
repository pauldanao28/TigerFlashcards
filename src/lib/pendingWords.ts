import { supabase } from "@/lib/supabase";

// Same localStorage cache key AddWordsSheet's own Queue tab reads on mount (before
// reconciling with the DB) — writing it here too means a word queued from elsewhere
// (e.g. Translate) shows up there immediately, with no network round trip needed.
const pendingWordsKey = (userId: string) => `flashkado-word-list-${userId}`;

/**
 * Merges `words` into the user's pending_words queue (profiles.pending_words) —
 * the same list AddWordsSheet's Queue tab holds. Callers that want a "stage for
 * review, don't add to the deck yet" flow (rather than Reader/Watch's straight-
 * to-deck useAddWords.processWords) use this instead.
 */
const running=new Map<string,Promise<void>>();
export function queuePendingWords(userId:string,words:string[],isCurrent:()=>boolean=()=>true):Promise<void>{
  const toAdd=[...new Set(words.map(word=>word.trim()).filter(Boolean))];
  if(!toAdd.length)return Promise.resolve();
  const guard=async()=>{
    if(!isCurrent())throw new DOMException("Account or passage changed","AbortError");
    const {data,error}=await supabase.auth.getSession();
    if(error||data.session?.user.id!==userId||!isCurrent())throw new DOMException("Account or passage changed","AbortError");
  };
  const merge=async()=>{
    await guard();
    const {data,error}=await supabase.from("profiles").select("pending_words").eq("id",userId).abortSignal(AbortSignal.timeout(10000)).single();
    if(error||!data)throw error??Error("Existing pending words could not be read");
    const current=data.pending_words??[];
    if(!Array.isArray(current)||!current.every((word:unknown)=>typeof word==="string"))throw Error("Existing pending words could not be read");
    const merged=[...new Set([...current,...toAdd])];
    await guard();
    if(merged.length!==current.length){
      const {data:updated,error:writeError}=await supabase.from("profiles").update({pending_words:merged}).eq("id",userId).select("id").abortSignal(AbortSignal.timeout(12000)).maybeSingle();
      if(writeError||updated?.id!==userId)throw writeError??Error("Pending words were not confirmed");
    }
    // Only write the actual confirmed list. Failed reads/writes never erase it.
    try{localStorage.setItem(pendingWordsKey(userId),JSON.stringify(merged));}catch{}
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent("flashkado:pending-words-updated",{detail:{userId}}));
  };
  const previous=running.get(userId);
  const task=(async()=>{
    if(previous)await previous.catch(()=>{});
    if(typeof navigator!=="undefined"&&typeof navigator.locks?.request==="function"){
      await navigator.locks.request("flashkado-pending-word-merge-"+userId,merge);
    }else await merge();
  })();
  running.set(userId,task);
  const clear=()=>{if(running.get(userId)===task)running.delete(userId);};void task.then(clear,clear);
  return task;
}
