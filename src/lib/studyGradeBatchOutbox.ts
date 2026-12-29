// Draft only: no active Study imports until legacy compatibility is proven.
import {appendGrade,blankGradeOutbox,validateGradeEvent,validateGradeScore,type GradeEvent,type GradeIntent,type GradeOutbox,type GradeScore} from "./studyGradeBatchModel";
export type GradeOutboxStore=ReturnType<typeof createGradeOutboxStore>;
export function createGradeOutboxStore(factory:IDBFactory,id:()=>string,dbName="flashkado-study-grade-draft-v1"){
  let opening:Promise<IDBDatabase>|null=null;
  const open=():Promise<IDBDatabase>=>{
    if(opening)return opening;
    opening=new Promise<IDBDatabase>((resolve,reject)=>{
      const req=factory.open(dbName,1);
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("accounts"))req.result.createObjectStore("accounts",{keyPath:"account"});};
      req.onsuccess=()=>{const instance=req.result;instance.onversionchange=()=>{instance.close();opening=null;};resolve(instance);};
      req.onerror=()=>reject(req.error??Error("Study journal open failed"));
      req.onblocked=()=>reject(Error("Study journal blocked; reload other tabs"));
    }).catch(error=>{opening=null;throw error;});
    return opening;
  };
  function validate(state:GradeOutbox,account:string){
    if(!state||state.account!==account||!Array.isArray(state.pending)||!Array.isArray(state.conflicts)||!state.canonical||!Number.isSafeInteger(state.nextSeq)||state.nextSeq<1||
      state.pending.some(e=>e.account!==account||!validateGradeEvent(e))||
      state.conflicts.some(c=>c.event.account!==account||!validateGradeEvent(c.event))||
      Object.values(state.canonical).some(s=>s.account!==account||!validateGradeScore(s)))throw Error("Stored Study grade journal invalid; retained for explicit review");
  }
  const mutate=async(account:string,change:(state:GradeOutbox)=>GradeOutbox):Promise<GradeOutbox>=>{
    const instance=await open();
    return new Promise((resolve,reject)=>{
      const tx=instance.transaction("accounts","readwrite"),store=tx.objectStore("accounts"),req=store.get(account);
      let result:GradeOutbox,cause:unknown;
      req.onsuccess=()=>{
        try{
          // The initial device identity and sequence are allocated inside the
          // same account transaction, even when two tabs boot simultaneously.
          const state=(req.result as GradeOutbox|undefined)??blankGradeOutbox(account,id());
          validate(state,account);
          result=change(state);validate(result,account);
          if(!req.result||result!==state)store.put(result);
        }catch(error){cause=error;tx.abort();}
      };
      tx.oncomplete=()=>resolve(result);
      tx.onerror=()=>reject(cause??tx.error??Error("Study journal transaction failed"));
      tx.onabort=()=>reject(cause??tx.error??Error("Study journal transaction aborted"));
    });
  };
  const append=async(account:string,intent:GradeIntent,baseline:GradeScore):Promise<{state:GradeOutbox;event:GradeEvent}>=>{
    let event:GradeEvent|undefined;
    const state=await mutate(account,previous=>{const result=appendGrade(previous,intent,id(),baseline);event=result.event;return result.state;});
    if(!event)throw Error("Grade event was not committed");
    // The caller may advance a card only AFTER this promise resolves.
    return {state,event};
  };
  const close=async()=>{if(opening){try{(await opening).close();}finally{opening=null;}}};
  return {mutate,append,read:(account:string)=>mutate(account,state=>state),close};
}
