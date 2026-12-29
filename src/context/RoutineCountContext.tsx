"use client";
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from "react";
import {useAuth} from "@/context/AuthContext";
import {countDay,COUNT_SKILLS,COUNT_TARGETS,COUNT_SOURCES,countReceiptKey,normalizeTargets,type CountSkill,type CountReceipt} from "@/lib/routineCountModel";
import {countIdb} from "@/lib/routineCountIdb";
import {mutateOutbox,readReadAloudRoutineReceipts,removeTransferredReadAloudReceipts} from "@/lib/readAloudSyncOutbox";
import {transferReadAloudRoutineReceipts} from "@/lib/readAloudRoutineBridge";
import {createCountLane,type Snapshot,type TargetRow} from "@/lib/routineCountTransport";
import {bindCountAccount,COUNT_SOURCE_UPDATED,COUNT_SOURCE_ERROR} from "@/lib/routineCountClient";
import {readReviewQueue,type QueuedReview} from "@/lib/offlineReviewQueue";
import {createWeakRescueOutbox} from "@/lib/weakRescueOutbox";
import type {RescueRound} from "@/lib/weakRescueProgress";
import {WEAK_RESCUE_UPDATED} from "@/lib/weakRescueClient";
type Counts=Record<CountSkill,number>;
type State={account:string|null;day:string;counts:Counts;pending:Counts;targets:Counts;status:"loading"|"synced"|"pending"|"offline"|"error";message?:string};
type Store=State&{saveTargets:(v:Counts)=>Promise<boolean>;refresh:()=>void};
const empty=()=>Object.fromEntries(COUNT_SKILLS.map(k=>[k,0])) as Counts;
const first=(account:string|null):State=>({account,day:countDay(),counts:empty(),pending:empty(),targets:COUNT_TARGETS,status:"loading"});
const Context=createContext<Store>({...first(null),saveTargets:async()=>false,refresh:()=>{}});
export const useRoutineCount=()=>useContext(Context);
type Local={receipts:Map<string,CountReceipt>;reviews:Map<string,QueuedReview>;rescue:Map<string,RescueRound>};
function local():Local{return {receipts:new Map(),reviews:new Map(),rescue:new Map()}}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function targetsCache(account:string){return "flashkado-count-targets-v1:"+encodeURIComponent(account);}
function cachedTargets(account:string):Counts{try{return normalizeTargets(JSON.parse(localStorage.getItem(targetsCache(account))??"null"))}catch{return COUNT_TARGETS}}
export function RoutineCountProvider({children}:{children:ReactNode}){
 const {user}=useAuth(),account=user?.id??null;
 const [state,setState]=useState<State>(()=>first(null));
 const engine=useRef<{account:string;save:(v:Counts)=>Promise<boolean>;refresh:()=>void}|null>(null);
 useEffect(()=>{
  bindCountAccount(account);
  if(!account){setState(first(null));return}
  const uid=account;
  let alive=true,day=countDay(),status:State["status"]="loading",message:string|undefined,targets=cachedTargets(account),baseline:Snapshot|null=null,targetRevision:TargetRow|null=null,seen=local();
  let snapshotFresh=false,flight=false,rerun=false,next:ReturnType<typeof setTimeout>|null=null,lastAttempt=0,retries=0;
  const store=countIdb(account),lane=createCountLane(account,()=>alive);
  const current=()=>alive&&lane.current();
  let bridgeFlight:Promise<number>|null=null,bridgeError:string|undefined;
  function transferBridge(){
   if(bridgeFlight)return bridgeFlight;
   const task=transferReadAloudRoutineReceipts({read:()=>readReadAloudRoutineReceipts(uid),record:r=>store.record(r),remove:async rows=>{await mutateOutbox(uid,x=>current()?removeTransferredReadAloudReceipts(x,rows):x)},isCurrent:current});
   bridgeFlight=task;void task.then(()=>{if(bridgeFlight===task)bridgeFlight=null},()=>{if(bridgeFlight===task)bridgeFlight=null});return task;
  }
  function overlay(){
   if(!current()||day!==countDay())return;
   const counts={...(baseline?.counts??empty())},pending=empty(),known=new Set((baseline?.receipts??[]).map(countReceiptKey)),knownReviews=new Set(baseline?.reviews??[]),knownRescue=new Set(baseline?.rescue??[]);
   for(const [key,r] of seen.receipts)if(r.study_date===day&&!known.has(key))pending[COUNT_SOURCES[r.source]]++;
   for(const [key,r] of seen.reviews)if(!knownReviews.has(key)&&Number.isFinite(Date.parse(r.reviewedAt))&&countDay(Date.parse(r.reviewedAt))===day)pending.vocabulary++;
   for(const [key,r] of seen.rescue)if(!knownRescue.has(key)&&r.study_date===day)pending.vocabulary+=new Set(r.completed_card_ids).size;
   setState({account,day,counts,pending,targets,status,message});
  }
  async function collect(){
   const d=day;
   // A full destination still needs its existing pending rows flushed. Do not
   // let bridge backpressure prevent the normal outbox from making progress.
   try{await transferBridge();bridgeError=undefined}catch(e){bridgeError=e instanceof Error?e.message:"Read Aloud activity transfer unavailable";}
   if(!current()||d!==day)return;
   const rows=await store.day(d);if(!current()||d!==day)return;
   for(const row of rows)if(row.pending)seen.receipts.set(countReceiptKey(row.receipt),row.receipt);
   for(const r of readReviewQueue(uid))if(uuid.test(r.id)&&Number.isFinite(Date.parse(r.reviewedAt))&&countDay(Date.parse(r.reviewedAt))===d)seen.reviews.set(r.id,r);
   for(const r of createWeakRescueOutbox(localStorage,uid).list())if(uuid.test(r.round_id)&&r.study_date===d)seen.rescue.set(r.round_id,r);
  }
  async function run(){
   if(!current()||flight)return;flight=true;lastAttempt=Date.now();
   try{
    if(day!==countDay()){day=countDay();baseline=null;seen=local();snapshotFresh=false;status="loading";message=undefined}
    await collect();if(!current())return;
    if(!navigator.onLine){status=bridgeError?"error":"offline";message=bridgeError??"Activity saved locally. Sync when online.";overlay();return}
    const startedDay=day,rows=await store.pending(50);
    if(rows.length){
      const canonical=await lane.append(rows);if(!current())return;
      if(canonical.length!==rows.length||new Set(canonical.map(countReceiptKey)).size!==rows.length||canonical.some(r=>!rows.some(x=>countReceiptKey(r)===countReceiptKey(x))))throw Error("Count batch ACK did not match")
      const byKey=new Map(canonical.map(r=>[countReceiptKey(r),r]));
      for(const row of rows){
       const saved=byKey.get(countReceiptKey(row));if(!saved)continue;
       if(!current())return;
       if(await store.acknowledge(row,saved,current)&&saved.study_date!==row.study_date)seen.receipts.delete(countReceiptKey(row));
      }
    }
    await collect();if(!current()||startedDay!==day)return;
    // The same pending IDs are reconciled in one server snapshot. A new event
    // happening during this fetch stays in seen and is counted locally once.
    const rs=[...seen.receipts.values()].slice(0,100),rv=[...seen.reviews.keys()].slice(0,100),wr=[...seen.rescue.keys()].slice(0,100);
    const snap=await lane.snapshot(startedDay,rs,rv,wr);if(!current()||startedDay!==day||day!==countDay())return;
    baseline=snap;snapshotFresh=true;targetRevision=snap.targets;targets=snap.targets?normalizeTargets(snap.targets):COUNT_TARGETS;
    try{localStorage.setItem(targetsCache(uid),JSON.stringify(targets))}catch{}
    // Remove IDs which server already includes. Existing review and rescue
    // queues remain their source of truth and are never written by this provider.
    for(const r of snap.receipts)seen.receipts.delete(countReceiptKey(r));for(const id of snap.reviews)seen.reviews.delete(id);for(const id of snap.rescue)seen.rescue.delete(id);
    const pending=await store.pending(1);if(!current())return;
    status=bridgeError?"error":pending.length||seen.reviews.size||seen.rescue.size||seen.receipts.size?"pending":"synced";
    message=bridgeError??(status==="pending"?"Some activity is waiting to sync.":undefined);overlay();
    if(pending.length){retries=0;schedule(60000);}
    else if(bridgeError){if(retries<3)schedule(Math.min(300000,60000*2**retries++));}
    else retries=0;
   }catch(e){if(current()){status="error";message=e instanceof Error?e.message:"Count sync unavailable";overlay();if(navigator.onLine&&retries<3)schedule(Math.min(300000,60000*2**retries++));}}
   finally{flight=false;if(rerun&&current()){rerun=false;schedule(60000);}}
  }
  function schedule(delay=60000){
   if(!current()||next)return;
   const wait=Math.max(delay,60000-(Date.now()-lastAttempt));
   next=setTimeout(()=>{next=null;void run()},Math.max(0,wait));
  }
  function changed(event:Event){
   const d=(event as CustomEvent).detail;
   if(d?.account!==account&&d?.userId!==account)return;
   if(day!==countDay()){day=countDay();baseline=null;seen=local();snapshotFresh=false;}
   retries=0;if(flight)rerun=true;
   void collect().then(()=>{if(current()){status=bridgeError?"error":navigator.onLine?"pending":"offline";message=bridgeError;overlay();schedule();}}).catch(e=>{if(current()){status="error";message=e instanceof Error?e.message:"Count storage unavailable";overlay()}});
  }
  function failed(event:Event){const d=(event as CustomEvent).detail;if(d?.account===account&&current()){status="error";message=d.message;overlay()}}
  function wake(){
   if(!current())return;
   retries=0;if(day!==countDay()){day=countDay();baseline=null;seen=local();snapshotFresh=false;status="loading";overlay();schedule(0)}
   else if(!snapshotFresh||status==="pending"||status==="offline"||status==="error"||Date.now()-lastAttempt>=180000)schedule(0);
  }
  // Only an intentional target save writes settings; no writes on mount,
  // idle, typing, or time. Require loaded server revision, not a local guess.
  async function save(values:Counts){
   if(!current())return false;
   if(!snapshotFresh||!navigator.onLine||flight){message="Wait for the current sync or reconnect before saving goals.";overlay();return false;}
   flight=true;
   try{const saved=await lane.saveTargets(normalizeTargets(values),targetRevision);if(!current())return false;
    targetRevision=saved;targets=normalizeTargets(saved);try{localStorage.setItem(targetsCache(uid),JSON.stringify(targets))}catch{}message=undefined;overlay();return true;
   }catch(e){if(current()){status="error";message=e instanceof Error?e.message:"Goal save failed";overlay();}return false}
   finally{flight=false;if(rerun&&current()){rerun=false;schedule(60000);}}
  }
  engine.current={account,save,refresh:()=>schedule(0)};
  setState({...first(account),targets});void run();
  window.addEventListener(COUNT_SOURCE_UPDATED,changed);window.addEventListener(WEAK_RESCUE_UPDATED,changed);
  window.addEventListener(COUNT_SOURCE_ERROR,failed);window.addEventListener("online",wake);document.addEventListener("visibilitychange",wake);
  // Wake only at Singapore midnight, not on a timer/tick of activity.
  const midnight=()=>{const ms=Date.parse(day+"T00:00:00+08:00")+86400000;return Math.max(1000,ms-Date.now()+500)};
  let boundary=setTimeout(function roll(){wake();boundary=setTimeout(roll,midnight())},midnight());
  return ()=>{alive=false;bindCountAccount(null);lane.close();if(engine.current?.account===account)engine.current=null;if(next)clearTimeout(next);clearTimeout(boundary);window.removeEventListener(COUNT_SOURCE_UPDATED,changed);window.removeEventListener(WEAK_RESCUE_UPDATED,changed);window.removeEventListener(COUNT_SOURCE_ERROR,failed);window.removeEventListener("online",wake);document.removeEventListener("visibilitychange",wake)};
 },[account]);
 const scoped=state.account===account?state:first(account);
 return <Context.Provider value={{...scoped,saveTargets:v=>engine.current?.account===account?engine.current.save(v):Promise.resolve(false),refresh:()=>{if(engine.current?.account===account)engine.current.refresh()}}}>{children}</Context.Provider>;
}
