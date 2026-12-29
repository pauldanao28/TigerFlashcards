export const STUDY_DECK_TTL_MS=180_000;
export const STUDY_RETENTION_TTL_MS=90_000;
type Ticket={key:string;revision:number;controller:AbortController};
export function studyDeckScope(userId:string,deckId:string){return JSON.stringify([userId,deckId]);}

// A single active read per component. Scope change or invalidation cancels
// superseded network requests; successful refreshes alone advance freshness.
export function createStudyReadGate(now=Date.now){
  let scope:string|null=null,active:Ticket|null=null,lastSuccess:number|null=null,revision=0,completedRevision=-1;
  const cancel=()=>{active?.controller.abort();active=null;};
  return {
    begin(key:string,ttl:number,force=false,throttleDirty=false):Ticket|null{
      if(scope!==key){cancel();scope=key;lastSuccess=null;revision=0;completedRevision=-1;}
      if(active)return null;
      if(!force&&lastSuccess!==null&&now()-lastSuccess<ttl&&(throttleDirty||completedRevision===revision))return null;
      active={key,revision,controller:new AbortController()};
      return active;
    },
    isCurrent(ticket:Ticket){return active===ticket&&!ticket.controller.signal.aborted;},
    finish(ticket:Ticket,success:boolean){
      if(active!==ticket||ticket.controller.signal.aborted)return false;
      active=null;
      if(!success)ticket.controller.abort();
      if(success){lastSuccess=now();completedRevision=ticket.revision;}
      return true;
    },
    invalidate(key:string,abort=false){if(scope===key){revision++;if(abort)cancel();}},
    cancel(key?:string){if(!key||scope===key){const wasActive=!!active;cancel();return wasActive;}return false;},
  };
}

export function studyDeckMarkerKey(userId:string){return "flashkado-study-invalidated-"+userId;}
export const STUDY_DECK_MUTATION_EVENT="flashkado:study-deck-mutated";
let mutationSequence=0;
// Shared by Cards and Study across SPA route remounts, independent of listeners
// and storage availability. The persisted marker still handles other tabs.
const studyDeckMemoryMarkers=new Map<string,string>();
export function signalStudyDeckMutation(userId:string){
  if(typeof window==="undefined")return;
  const marker=Date.now()+":"+ ++mutationSequence+":"+Math.random();
  studyDeckMemoryMarkers.set(userId,marker);
  try{localStorage.setItem(studyDeckMarkerKey(userId),marker);}catch{}
  window.dispatchEvent(new CustomEvent(STUDY_DECK_MUTATION_EVENT,{detail:{userId}}));
}
export function readStudyDeckMarker(userId:string){
  let persisted="";
  try{persisted=localStorage.getItem(studyDeckMarkerKey(userId))??"";}catch{}
  return JSON.stringify([studyDeckMemoryMarkers.get(userId)??"",persisted]);
}

export function assertStudyReadCurrent(signal:AbortSignal,isCurrent:()=>boolean){
  if(signal.aborted||!isCurrent())throw new DOMException("Study read superseded","AbortError");
}

// One bound per page/flag request; parent cancellation immediately aborts it.
export async function withStudyReadTimeout<T>(parent:AbortSignal,ms:number,read:(signal:AbortSignal)=>PromiseLike<T>):Promise<T>{
  const controller=new AbortController();
  const abort=()=>controller.abort();
  if(parent.aborted)abort();
  else parent.addEventListener("abort",abort,{once:true});
  const timer=setTimeout(abort,ms);
  try {
    if(controller.signal.aborted)throw new DOMException("Study read canceled","AbortError");
    const value=await read(controller.signal);
    if(controller.signal.aborted)throw new DOMException("Study read canceled","AbortError");
    return value;
  }finally{clearTimeout(timer);parent.removeEventListener("abort",abort);}
}
function waitRetry(signal:AbortSignal,ms:number):Promise<void>{
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(new DOMException("Study read canceled","AbortError"));return;}
    const abort=()=>{clearTimeout(timer);reject(new DOMException("Study read canceled","AbortError"));};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},ms);
    signal.addEventListener("abort",abort,{once:true});
  });
}
export async function readStudyPages<T>(read:(from:number,size:number)=>Promise<T[]>,signal:AbortSignal,isCurrent:()=>boolean,size=1000,backoffMs=500):Promise<T[]>{
  const rows:T[]=[];
  for(let from=0;;){
    let page:T[]=[];
    for(let attempt=0;;attempt++){
      assertStudyReadCurrent(signal,isCurrent);
      try{page=await read(from,size);assertStudyReadCurrent(signal,isCurrent);break;}
      catch(error){assertStudyReadCurrent(signal,isCurrent);if(attempt>=2)throw error;await waitRetry(signal,backoffMs*2**attempt);}
    }
    rows.push(...page);
    if(page.length<size)return rows;
    from+=page.length;
  }
}

export type StudyDeckFreshness={scope:string;marker:string;fetchedAt:number};
export function studyDeckSnapshotFresh(record:StudyDeckFreshness|null,scope:string,marker:string,now=Date.now()){
  return !!record&&record.scope===scope&&record.marker===marker&&now>=record.fetchedAt&&now-record.fetchedAt<STUDY_DECK_TTL_MS;
}
