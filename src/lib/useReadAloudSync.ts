"use client";
import {useEffect,useRef,useState} from "react";
import {supabase} from "./supabase";
import {createReadAloudCoordinator,type SyncStatus} from "./readAloudSyncCoordinator";
import {createReadAloudSupabaseTransport} from "./readAloudSyncSupabase";
import {countSourceChanged} from "./routineCountClient";
import {mutateOutbox} from "./readAloudSyncOutbox";
import {legacyToSyncState,readLegacyBackup} from "./readAloudSyncLegacy";
import {emptySyncState,type SyncState,type PendingIntent,type SyncIntent} from "./readAloudSyncState";
type Coordinator=ReturnType<typeof createReadAloudCoordinator>;
type View={state:SyncState;status:SyncStatus;conflict:string|null;pending:PendingIntent[];blocked?:PendingIntent;revision:number|null;ready:boolean};
const initial=():View=>({state:emptySyncState(),status:"local",conflict:null,pending:[],revision:null,ready:false});
export function useReadAloudSync(userId:string){
  const [view,setView]=useState(initial);
  const latest=useRef<View>(view);
  const coordinator=useRef<Coordinator|null>(null);
  const generation=useRef(0);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const gen=++generation.current,revoked=new AbortController();
    let verified=false,booted=false,channel:BroadcastChannel|null=null;
    const live=()=>generation.current===gen&&!revoked.signal.aborted&&verified;
    const publish=(next:View)=>{if(generation.current===gen&&!revoked.signal.aborted){latest.current=next;setView(next);}};
    publish(initial());
    const accountEvent=(event:string,session:{user:{id:string}}|null)=>{
      if(generation.current!==gen||revoked.signal.aborted)return;
      if(event==="SIGNED_OUT"||event==="PASSWORD_RECOVERY"||session?.user.id!==userId){
        // Initial null is allowed while auth is still resolving; once verified,
        // invalidation is immediate and no old UI/action remains accessible.
        if(event==="INITIAL_SESSION"&&!verified&&!session)return;
        verified=false;coordinator.current?.close();coordinator.current=null;
        latest.current=initial();setView(initial());revoked.abort();
      }
    };
    const {data:{subscription}}=supabase.auth.onAuthStateChange(accountEvent);
    const localMarker="flashkado:read-aloud-sync-local:"+encodeURIComponent(userId);
    const notify=()=>{
      if(channel){channel.postMessage("changed");return;}
      try{localStorage.setItem(localMarker,Date.now()+":"+Math.random());}catch{}
    };
    const local=async(change:Parameters<typeof mutateOutbox>[1])=>{
      let changed=false;
      const result=await mutateOutbox(userId,current=>{if(!live())throw new DOMException("Account changed","AbortError");const next=change(current);changed=next!==current;return next;});
      if(changed&&live())notify();return result;
    };
    const reload=()=>{if(live())void coordinator.current?.reloadLocal().catch(()=>{});};
    const onStorage=(event:StorageEvent)=>{if(event.key===localMarker)reload();};
    const onOnline=()=>{if(live())void coordinator.current?.refresh(latest.current.pending.length>0);};
    const onVisibility=()=>{if(live())void coordinator.current?.refresh(latest.current.pending.length>0);};
    window.addEventListener("storage",onStorage);window.addEventListener("online",onOnline);
    document.addEventListener("visibilitychange",onVisibility);
    void(async()=>{
      try{
        const {data,error}=await supabase.auth.getSession();
        if(generation.current!==gen||revoked.signal.aborted)return;
        if(error||data.session?.user.id!==userId)throw Error("Account unavailable");
        verified=true;
        try{channel=new BroadcastChannel(localMarker);channel.onmessage=reload;}catch{}
        const stored=await local(x=>x);
        if(!live())return;
        // Once migrated, original v1 keys are immutable recovery backups. Do not
        // re-import them after a successful/queued migration or on every reopen.
        const backup=stored.legacyQueued?stored.legacyBackup??{activeRaw:null,shelfRaw:null}:readLegacyBackup(localStorage,userId);
        const legacy=stored.legacyQueued?emptySyncState():await legacyToSyncState(backup);
        if(!live())return;
        const instance=createReadAloudCoordinator({userId,api:createReadAloudSupabaseTransport(userId,live,revoked.signal),local,isCurrent:live,online:()=>navigator.onLine,
          onState:(state,status,conflict,pending,blocked,revision)=>publish({state,status,conflict,pending,blocked,revision:revision??null,ready:booted})});
        coordinator.current=instance;
        // Mark ready after the durable local transaction, before the network read.
        // Existing local practice and pending intents stay usable during slow sync.
        await instance.initialize(backup,legacy,current=>{
          // A brand-new empty device must still discover any account passage
          // before offering Generate; a durable cache/pending work can open now.
          if(live()&&(current.confirmed!==undefined||current.pending.length>0))booted=true;
        });
        if(live()&&!booted){booted=true;publish({...latest.current,ready:true});}
      }catch{
        if(generation.current===gen&&!revoked.signal.aborted)publish({...initial(),status:"error",conflict:"Read Aloud data could not be opened. Existing local passages are retained. Retry when ready."});
      }
    })();
    return ()=>{
      generation.current++;verified=false;revoked.abort();coordinator.current?.close();coordinator.current=null;
      subscription.unsubscribe();channel?.close();
      window.removeEventListener("storage",onStorage);window.removeEventListener("online",onOnline);document.removeEventListener("visibilitychange",onVisibility);
    };
  },[userId,attempt]);
  return {view,latest,
    mutate:async(intent:SyncIntent,retainConflict=false,routineDay?:string)=>{
      const instance=coordinator.current;
      if(!instance)return false;
      const accepted=await instance.mutate(intent,retainConflict,routineDay);
      if(accepted&&routineDay!==undefined&&coordinator.current===instance)countSourceChanged(userId);
      return accepted;
    },
    resolve:async(expected:PendingIntent,replacement:SyncIntent)=>{if(!coordinator.current)throw Error("Sync unavailable");await coordinator.current.resolve(expected,replacement);},
    flush:()=>coordinator.current?.refresh(true)??Promise.resolve(),
    retry:()=>{if(coordinator.current)void coordinator.current.refresh(latest.current.pending.length>0);else setAttempt(n=>n+1);}
  };
}
