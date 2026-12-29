import { appendRoutineInterval, blankRoutineTotals, mergeRoutineSessions, routineDay, routineJournalPrefix, routineTotals, sampleRoutine, splitRoutineInterval, startRoutine, touchRoutine, validRoutineSession, ROUTINE_CHECKPOINT_MS, type RoutineActive, type RoutineClock, type RoutineMode, type RoutineSession, type RoutineSkill, type RoutineTotals } from "./routineActiveTime";
export type RoutineSnapshot = { account:string|null; day:string; totals:RoutineTotals; eligible:RoutineSkill|null; token:string|null; active:RoutineSkill|null; mode:RoutineMode|null; storageError:boolean; confirmedTotals:RoutineTotals; cloudStatus:"local"|"syncing"|"synced"|"offline"|"error" };
type Claim={token:string;account:string;skill:RoutineSkill;mode:RoutineMode;autoPlayback?:boolean};
type Journal=Pick<Storage,"length"|"key"|"getItem"|"setItem">;
type Options={clock:()=>RoutineClock;foreground:()=>boolean; storage:()=>Journal; id:()=>string; onCheckpoint?:(account:string,day:string,row:RoutineSession)=>void};
export const emptyRoutineSnapshot:RoutineSnapshot={account:null,day:"",totals:blankRoutineTotals(),eligible:null,token:null,active:null,mode:null,storageError:false,confirmedTotals:blankRoutineTotals(),cloudStatus:"local"};
export function createRoutineTracker(options:Options){
  let account:string|null=null,day="",active:RoutineActive|null=null,lastSave=0,storageError=false;
  let selected:string|null=null,cloudStatus:RoutineSnapshot["cloudStatus"]="local";
  let confirmedByDay=new Map<string,RoutineSession[]>();
  const manualPaused=new Set<string>();
  const claims=new Map<string,Claim>();
  let memory=new Map<string,RoutineSession[]>(),dirty=new Map<string,Map<string,RoutineSession>>();
  const isolated=new Map<string,{memory:typeof memory;dirty:typeof dirty;storageError:boolean;confirmedByDay:typeof confirmedByDay}>();
  const listeners=new Set<()=>void>();
  let snapshot=emptyRoutineSnapshot;
  const currentClaim=()=>selected?claims.get(selected):undefined;
  const publish=()=>{
    const claim=currentClaim();
    snapshot={account,day,totals:account?routineTotals(memory.get(day)??[],day):blankRoutineTotals(),eligible:claim?.account===account?claim.skill:null,token:claim?.account===account?claim.token:null,active:active?.skill??null,mode:claim?.account===account?claim.mode:null,storageError,confirmedTotals:account?routineTotals(confirmedByDay.get(day)??[],day):blankRoutineTotals(),cloudStatus};
    for(const fn of listeners)fn();
  };
  const readDay=(target:string)=>{
    if(!account)return;
    try {
      const store=options.storage(),prefix=routineJournalPrefix(account,target),rows:RoutineSession[]=[];
      for(let i=0;i<store.length;i++){
        const key=store.key(i);if(!key?.startsWith(prefix))continue;
        try{const row=JSON.parse(store.getItem(key)??"null");if(validRoutineSession(row,target)&&key===prefix+row.id)rows.push(row);}catch{/* malformed data skipped */}
      }
      memory.set(target,mergeRoutineSessions(rows,memory.get(target)??[]));
    }catch{storageError=true;}
  };
  const checkpoint=()=>{
    if(!account||!dirty.size)return;
    lastSave=options.clock().mono;
    if(options.onCheckpoint)for(const [target,rows] of dirty)for(const row of rows.values())if(validRoutineSession(row,target))options.onCheckpoint(account,target,row);
    try{
      const store=options.storage();
      for(const [target,rows] of dirty){
        for(const [id,row] of rows){
          if(!validRoutineSession(row,target))throw new Error("Invalid journal row");
          store.setItem(routineJournalPrefix(account,target)+id,JSON.stringify(row));
          rows.delete(id);
        }
        if(!rows.size)dirty.delete(target);
      }
      storageError=false;
    }catch{storageError=true;}
  };
  const pause=()=>{active=null;checkpoint();publish();};
  const refreshDay=(now:RoutineClock)=>{
    const next=routineDay(now.wall);
    if(next===day)return;
    day=next;readDay(day);
  };
  const record=(session:RoutineActive, interval:{start:number;end:number})=>{
    for(const {day:target,interval:part} of splitRoutineInterval(interval)){
      const rows=memory.get(target)??[],old=rows.find(x=>x.id===session.sessionId)??{id:session.sessionId,skill:session.skill,started:session.started.wall,intervals:[]};
      const row=appendRoutineInterval(old,part);
      if(row.intervals.length>256){active=null;continue;}
      memory.set(target,[...rows.filter(x=>x.id!==row.id),row]);
      let pending=dirty.get(target);if(!pending){pending=new Map();dirty.set(target,pending);}pending.set(row.id,row);
    }
  };
  const tick=()=>{
    if(!account)return;
    const now=options.clock(),previousDay=day;
    refreshDay(now);
    if(active){
      const previous=active,result=sampleRoutine(previous,now,options.foreground());
      active=result.active;
      if(!active&&previous.mode!=="interactive"&&now.mono>=previous.deadline)manualPaused.add(previous.token);
      if(result.interval)record(previous,result.interval);
      if(!active||now.mono-lastSave>=ROUTINE_CHECKPOINT_MS)checkpoint();
      publish();
    }else if(dirty.size&&now.mono-lastSave>=ROUTINE_CHECKPOINT_MS){checkpoint();publish();}
    else if(previousDay!==day)publish();
  };
  const choose=()=>{
    const next=[...claims.values()].reverse().find(x=>x.account===account)?.token??null;
    if(next!==selected){if(active)pause();selected=next;publish();}
  };
  const setAccount=(uid:string|null)=>{
    if(uid===account)return;
    pause();
    // Preserve failed old-account checkpoints in memory, but never write
    // them with the new account. Retry only when the original account returns.
    if(account)isolated.set(account,{memory,dirty,storageError,confirmedByDay});
    const restored=uid?isolated.get(uid):undefined;
    account=uid;active=null;manualPaused.clear();selected=null;storageError=restored?.storageError??false;
    memory=restored?.memory??new Map();dirty=restored?.dirty??new Map();confirmedByDay=restored?.confirmedByDay??new Map();cloudStatus="local";day="";
    if(uid)isolated.delete(uid);
    for(const [token,claim] of claims)if(claim.account!==uid)claims.delete(token);
    if(uid)refreshDay(options.clock());
    choose();publish();
  };
  const register=(claim:Claim)=>{
    claims.delete(claim.token);claims.set(claim.token,claim);choose();
    return ()=>{if(claims.get(claim.token)!==claim)return;claims.delete(claim.token);choose();};
  };
  const start=(token?:string,automatic=false)=>{
    const claim=currentClaim();
    if(!account||!claim||claim.account!==account||(token&&claim.token!==token)||!options.foreground()||(automatic&&manualPaused.has(claim.token)))return;
    if(active?.token===claim.token)return;
    if(active)pause();
    if(!automatic)manualPaused.delete(claim.token);
    const now=options.clock();refreshDay(now);lastSave=now.mono;
    active=startRoutine(claim.token,claim.skill,claim.mode,now,options.id());
    publish();
  };
  const touch=(token:string,uid:string)=>{
    const claim=currentClaim();
    if(!claim||uid!==account||claim.account!==uid||claim.token!==token||manualPaused.has(token)||!options.foreground())return;
    if(active){tick();if(active)active=touchRoutine(active,options.clock());}
    if(!active&&claim.mode==="interactive")start(token,true);
  };
  const manualStop=()=>{if(selected)manualPaused.add(selected);pause();};
  const resumePlayback=()=>{const claim=currentClaim();if(claim?.mode==="playback"&&claim.autoPlayback)start(claim.token,true);};
  const refresh=()=>{if(account){refreshDay(options.clock());readDay(day);publish();}};
  const ingestCloud=(uid:string,target:string,confirmed:RoutineSession[],pending:RoutineSession[])=>{if(account!==uid)return;confirmedByDay.set(target,confirmed);memory.set(target,mergeRoutineSessions(confirmed,pending,memory.get(target)??[]));publish();};
  const setCloudStatus=(uid:string,status:RoutineSnapshot["cloudStatus"])=>{if(account===uid&&cloudStatus!==status){cloudStatus=status;publish();}};
  const pendingCount=()=>[...dirty.values()].reduce((n,rows)=>n+rows.size,0);
  return {setAccount,register,start,touch,manualStop,pause,tick,refresh,checkpoint,pendingCount,resumePlayback,ingestCloud,setCloudStatus,
    subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},
    getSnapshot:()=>snapshot};
}
export type RoutineTracker=ReturnType<typeof createRoutineTracker>;
