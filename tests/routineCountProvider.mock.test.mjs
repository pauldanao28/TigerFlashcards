import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const require=createRequire(import.meta.url),ts=require("typescript"),React=require("react"),{create,act}=require("react-test-renderer");
await import(pathToFileURL(require.resolve("fake-indexeddb/auto")).href);
const source=path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
function moduleWith(path,imports={}){
 let code=ts.transpileModule(source(path),{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const [key,value] of Object.entries(imports))code=code.replaceAll(JSON.stringify(key),JSON.stringify(value));
 return url(code);
}
const model=moduleWith("lib/routineCountModel.ts");
const session=moduleWith("lib/readAloudSession.ts");
const state=moduleWith("lib/readAloudSyncState.ts",{"./readAloudSession":session});
const outbox=moduleWith("lib/readAloudSyncOutbox.ts",{"./readAloudSyncState":state,"./routineCountModel":model});
const countStore=moduleWith("lib/routineCountIdb.ts",{"./routineCountModel":model});
const countClient=moduleWith("lib/routineCountClient.ts",{"./routineCountModel":model,"./routineCountIdb":countStore});
const bridge=moduleWith("lib/readAloudRoutineBridge.ts");
const auth=url("export function useAuth(){return {user:globalThis.countAuth?{id:globalThis.countAuth}:null}}");
const lane=url("export const createCountLane=globalThis.countLaneMock");
const reviews=url("export function readReviewQueue(account){return globalThis.fixtureReviewRows.get(account)??[]}");
const rescue=url("export function createWeakRescueOutbox(_storage,account){return {list:()=>globalThis.fixtureRescueRows.get(account)??[]}}");
const rescueEvents=url("export const WEAK_RESCUE_UPDATED='fixture-rescue'");
const providerUrl=moduleWith("context/RoutineCountContext.tsx",{
 "react":pathToFileURL(require.resolve("react")).href,"react/jsx-runtime":pathToFileURL(require.resolve("react/jsx-runtime")).href,
 "@/context/AuthContext":auth,"@/lib/routineCountModel":model,"@/lib/routineCountIdb":countStore,"@/lib/readAloudSyncOutbox":outbox,
 "@/lib/readAloudRoutineBridge":bridge,"@/lib/routineCountTransport":lane,"@/lib/routineCountClient":countClient,"@/lib/offlineReviewQueue":reviews,
 "@/lib/weakRescueOutbox":rescue,"@/lib/weakRescueClient":rescueEvents,
});
const {countReceiptKey,countDay,countReceipt,COUNT_TARGETS,COUNT_SOURCES}=await import(model),{countIdb}=await import(countStore);
const {recordRoutineCompletion,countSourceChanged}=await import(countClient);
const remote=new Map(),appendLog=[],snapshotLog=[],remoteReviews=new Map(),remoteRescue=new Map();let failNext=false,holdAppend=null;
globalThis.fixtureReviewRows=new Map();globalThis.fixtureRescueRows=new Map();
globalThis.countAuth="A";
globalThis.countLaneMock=(account,isCurrent)=>{
 let closed=false;
 const current=()=>!closed&&isCurrent();
 const table=()=>{if(!remote.has(account))remote.set(account,new Map());return remote.get(account)};
 return {current,close(){closed=true},async append(rows){
   appendLog.push({account,rows});if(holdAppend){const held=holdAppend;holdAppend=null;await held.promise;}
   if(failNext){failNext=false;throw Error("temporary failure")}
   for(const row of rows)if(!table().has(countReceiptKey(row)))table().set(countReceiptKey(row),row);
   return rows.map(row=>table().get(countReceiptKey(row)));
 },async snapshot(day,receipts,reviews,rescue){
   snapshotLog.push({account,day,receipts:receipts.map(countReceiptKey),reviews:[...reviews],rescue:[...rescue]});const counts={vocabulary:0,grammar:0,reading:0,listening:0,speaking:0};
   for(const value of table().values())if(value.study_date===day)counts[COUNT_SOURCES[value.source]]++;
   const confirmedReviews=remoteReviews.get(account)??new Set(),confirmedRescue=remoteRescue.get(account)??new Set();
   counts.vocabulary+=confirmedReviews.size+confirmedRescue.size;
   return {counts,receipts:receipts.flatMap(r=>table().has(countReceiptKey(r))?[table().get(countReceiptKey(r))]:[]),reviews:reviews.filter(id=>confirmedReviews.has(id)),rescue:rescue.filter(id=>confirmedRescue.has(id)),targets:null};
 },async saveTargets(v){return {...v,revision:1}}};
};
const {RoutineCountProvider,useRoutineCount}=await import(providerUrl);
const originalSetTimeout=globalThis.setTimeout,originalClearTimeout=globalThis.clearTimeout,originalNow=Date.now;
let now=Date.parse("2026-06-01T02:00:00Z"),serial=0;const timers=new Map();
globalThis.setTimeout=(fn,delay=0,...args)=>{if(delay<1000)return originalSetTimeout(fn,delay,...args);const id=++serial;timers.set(id,{fn:()=>fn(...args),due:now+delay});return id};
globalThis.clearTimeout=id=>{if(typeof id==="number"&&timers.has(id))timers.delete(id);else originalClearTimeout(id)};
Date.now=()=>now;
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
globalThis.window=new EventTarget();globalThis.document=new EventTarget();
Object.defineProperty(globalThis,"navigator",{value:{onLine:true},configurable:true});
const storage=new Map();
globalThis.localStorage={get length(){return storage.size},key:i=>[...storage.keys()][i]??null,getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(what){for(let i=0;i<500;i++){if(what())return;await tick()}assert(what(),"mounted state did not settle")}
async function advance(ms){now+=ms;const ready=[...timers].filter(([,r])=>r.due<=now);for(const [id,r] of ready){timers.delete(id);r.fn()}await tick()}
let rendered,stateNow;
function Probe(){stateNow=useRoutineCount();return null}
const tree=()=>React.createElement(RoutineCountProvider,null,React.createElement(Probe));

test("mounted provider batches receipts, fences old ACK, reconciles 101+ IDs and stops bounded retries",async()=>{
 try{
  await act(async()=>{rendered=create(tree())});
  await act(async()=>{await until(()=>snapshotLog.length===1);await tick();await tick()});
  assert.equal(stateNow.account,"A");assert.equal(stateNow.counts.speaking,0);assert.equal(appendLog.length,0);
  await act(async()=>{await recordRoutineCompletion("A","grammar_quiz","q1");await recordRoutineCompletion("A","listening_quiz","q2");await until(()=>[...timers.values()].some(r=>r.due-now<=60000))});
  assert.equal(appendLog.length,0);
  await act(async()=>{await advance(60000);await until(()=>appendLog.length===1&&snapshotLog.length===2);await tick();await tick()});
  assert.equal(appendLog[0].rows.length,2);assert.equal(stateNow.counts.grammar,1);assert.equal(stateNow.counts.listening,1);assert.equal((await countIdb("A").pending()).length,0);
  navigator.onLine=false;
  await act(async()=>{await recordRoutineCompletion("A","read_aloud_repeat","r1");await until(()=>[...timers.values()].some(r=>r.due-now<=60000));await advance(60000);await tick();await tick()});
  assert.equal(appendLog.length,1);assert.equal((await countIdb("A").pending()).length,1);
  navigator.onLine=true;failNext=true;
  await act(async()=>{window.dispatchEvent(new Event("online"));await advance(60000);await until(()=>appendLog.length===2);await tick();await tick()});
  assert.equal((await countIdb("A").pending()).length,1);
  await act(async()=>{await advance(60000);await until(()=>appendLog.length===3&&snapshotLog.length===3);await tick();await tick()});
  assert.equal((await countIdb("A").pending()).length,0);assert.equal(stateNow.counts.speaking,1);
  // Auth changes while a request is in flight. Mock server may still commit,
  // but the old generation cannot acknowledge or render the late result.
  let release;holdAppend={promise:new Promise(r=>{release=r})};
  await act(async()=>{await recordRoutineCompletion("A","read_aloud_repeat","r2");await until(()=>[...timers.values()].some(r=>r.due-now<=60000));await advance(60000);await until(()=>appendLog.length===4)});
  await act(async()=>{globalThis.countAuth="B";rendered.update(tree());await tick()});
  await act(async()=>{await until(()=>snapshotLog.some(r=>r.account==="B"));release();await tick();await tick()});
  assert.equal(stateNow.account,"B");assert.equal(stateNow.counts.speaking,0);assert.equal((await countIdb("A").pending()).length,1);assert.equal((await countIdb("B").pending()).length,0);
  // Transient primary IDB failure after the source has accepted an activity.
  // Mounted explicit Retry sync must recover the backup without a new grade.
  const nativeTransaction=IDBDatabase.prototype.transaction;let refused=false;
  IDBDatabase.prototype.transaction=function(names,mode,...args){if(!refused&&names==="receipts"&&mode==="readwrite"){refused=true;throw Error("temporary primary write failure")}return nativeTransaction.call(this,names,mode,...args)};
  try{await act(async()=>{assert.equal(await recordRoutineCompletion("B","grammar_quiz","recover-once"),true);await tick()})}finally{IDBDatabase.prototype.transaction=nativeTransaction}
  assert.equal((await countIdb("B").pending()).length,0);assert([...storage.keys()].some(k=>k.startsWith("flashkado-count-recovery-v1:B:")));
  await act(async()=>{stateNow.refresh();await until(()=>[...timers.values()].some(r=>r.due-now<=60000));await advance(60000);await until(()=>appendLog.some(r=>r.account==="B")&&snapshotLog.filter(r=>r.account==="B").length>=2);await tick();await tick()});
  assert.equal(stateNow.counts.grammar,1);assert.equal((await countIdb("B").pending()).length,0);assert(![...storage.keys()].some(k=>k.startsWith("flashkado-count-recovery-v1:B:")));
  assert.equal(appendLog.filter(r=>r.account==="B").length,1);
  // Riku regression: both durable stores reject one accepted source unit.
  // Async COUNT_SOURCE_UPDATED collection must not erase the memory-only
  // warning; an exact successful retry (not a generic status) clears it.
  async function failBoth(owner,unit){
   const put=localStorage.setItem,tx=IDBDatabase.prototype.transaction;let refused=false;
   localStorage.setItem=(key,value)=>{if(key.startsWith("flashkado-count-recovery-v1:"+owner+":"))throw Error("temporary backup failure");return put(key,value)};
   IDBDatabase.prototype.transaction=function(names,mode,...args){if(!refused&&names==="receipts"&&mode==="readwrite"){refused=true;throw Error("temporary IDB failure")}return tx.call(this,names,mode,...args)};
   try{await act(async()=>{assert.equal(await recordRoutineCompletion(owner,"sentence_speak",unit),false);await tick();await tick()})}
   finally{localStorage.setItem=put;IDBDatabase.prototype.transaction=tx}
  }
  await failBoth("B","memory-warning");
  assert.equal((await countIdb("B").pending()).length,0);assert(![...storage.keys()].some(k=>k.startsWith("flashkado-count-recovery-v1:B:")));
  assert.equal(stateNow.status,"error");assert.match(stateNow.message,/retained in memory; do not close/);assert.equal(stateNow.memoryOnly,true);assert.equal(rendered.root.findAllByProps({role:"alert"}).length,1);
  await act(async()=>{countSourceChanged("B");await tick();await tick()});
  assert.equal(stateNow.status,"error");assert.match(stateNow.message,/retained in memory; do not close/);
  await act(async()=>{rendered.root.findAllByType("button").find(b=>b.children.includes("Retry save")).props.onClick();await until(()=>[...timers.values()].some(r=>r.due-now<=60000));await advance(60000);await until(()=>appendLog.filter(r=>r.account==="B").length===2&&snapshotLog.filter(r=>r.account==="B").length>=3);await tick();await tick()});
  assert.equal(stateNow.counts.speaking,1);assert.equal(stateNow.status,"synced");assert.equal(stateNow.memoryOnly,false);assert.equal(rendered.root.findAllByProps({role:"alert"}).length,0);assert(!/retained in memory/.test(stateNow.message??""));assert.equal((await countIdb("B").pending()).length,0);
  assert.equal(appendLog.filter(r=>r.account==="B").flatMap(r=>r.rows).filter(r=>r.unit_id==="memory-warning").length,1);
  // A second owner-bound warning cannot appear in another account or clear
  // merely because that other account's sync succeeded.
  await failBoth("B","memory-account-fence");assert.match(stateNow.message,/retained in memory/);
  await act(async()=>{globalThis.countAuth="X";rendered.update(tree())});
  await act(async()=>{await until(()=>snapshotLog.some(r=>r.account==="X"));await tick();await tick()});
  assert.equal(stateNow.account,"X");assert.equal(stateNow.status,"synced");assert.equal(stateNow.memoryOnly,false);assert.equal(rendered.root.findAllByProps({role:"alert"}).length,0);assert(!/retained in memory/.test(stateNow.message??""));assert.equal(stateNow.counts.speaking,0);
  assert.equal(appendLog.filter(r=>r.account==="X").length,0);assert.equal(appendLog.filter(r=>r.account==="B").length,2);
  await act(async()=>{globalThis.countAuth="B";rendered.update(tree())});
  await act(async()=>{await until(()=>appendLog.filter(r=>r.account==="B").length===3&&snapshotLog.filter(r=>r.account==="B").length>=4);await tick();await tick()});
  assert.equal(stateNow.account,"B");assert.equal(stateNow.counts.speaking,2);assert.equal(stateNow.status,"synced");assert(!/retained in memory/.test(stateNow.message??""));assert.equal((await countIdb("B").pending()).length,0);
  assert.equal(appendLog.filter(r=>r.account==="B").flatMap(r=>r.rows).filter(r=>r.unit_id==="memory-account-fence").length,1);
  // Another tab committed 101+ pending IDs of every category. The existing
  // source queues deliberately remain stale throughout the reconciliation.
  const uuid=i=>"00000000-0000-4000-8000-"+String(i).padStart(12,"0");
  const makeReviews=n=>Array.from({length:n},(_,i)=>({id:uuid(i+1000),cardId:"c",direction:"jp_to_en",passed:true,reviewedAt:new Date(now).toISOString()}));
  const makeRescue=n=>Array.from({length:n},(_,i)=>({round_id:uuid(i+2000),study_date:countDay(),completed_card_ids:["c"+i],wrong_pairs:[]}));
  const cReviews=makeReviews(101),cRescue=makeRescue(101),cReceipts=Array.from({length:101},(_,i)=>countReceipt("grammar_quiz","c-"+i,countDay()));
  globalThis.fixtureReviewRows.set("C",cReviews);globalThis.fixtureRescueRows.set("C",cRescue);
  remoteReviews.set("C",new Set(cReviews.map(r=>r.id)));remoteRescue.set("C",new Set(cRescue.map(r=>r.round_id)));
  remote.set("C",new Map(cReceipts.map(r=>[countReceiptKey(r),r])));
  for(const row of cReceipts)await countIdb("C").record(row);
  await act(async()=>{globalThis.countAuth="C";rendered.update(tree())});
  await act(async()=>{await until(()=>snapshotLog.filter(r=>r.account==="C").length===1);await tick();await tick()});
  for(let i=0;i<5&&stateNow.status!=="synced";i++){const before=snapshotLog.filter(r=>r.account==="C").length;await act(async()=>{await until(()=>[...timers.values()].some(r=>r.due-now<=60000));await advance(60000);await until(()=>snapshotLog.filter(r=>r.account==="C").length>before);await tick();await tick()});}
  const cLog=snapshotLog.filter(r=>r.account==="C");
  assert(cLog.length>=2&&cLog.length<=4);assert.equal(cLog[0].reviews.length,100);assert.equal(cLog[1].reviews.length,1);
  assert.equal(cLog[0].rescue.length,100);assert.equal(cLog[1].rescue.length,1);
  assert.equal(cLog[0].receipts.length,100);assert.equal(cLog[1].receipts.length,1);
  assert.equal(stateNow.account,"C");assert.equal(stateNow.counts.vocabulary,202);assert.equal(stateNow.counts.grammar,101);
  assert.deepEqual(stateNow.pending,{vocabulary:0,grammar:0,reading:0,listening:0,speaking:0});assert.equal(stateNow.status,"synced");
  const cCount=cLog.length;await act(async()=>{await advance(300000);await tick()});assert.equal(snapshotLog.filter(r=>r.account==="C").length,cCount);
  // Peer-reproduced case: no Count IDB writes pending at all, but 101 legacy
  // review/rescue receipts already committed in another tab still need 2 reads.
  const eReviews=makeReviews(101),eRescue=makeRescue(101);
  globalThis.fixtureReviewRows.set("E",eReviews);globalThis.fixtureRescueRows.set("E",eRescue);
  remoteReviews.set("E",new Set(eReviews.map(r=>r.id)));remoteRescue.set("E",new Set(eRescue.map(r=>r.round_id)));
  await act(async()=>{globalThis.countAuth="E";rendered.update(tree())});
  await act(async()=>{await until(()=>snapshotLog.filter(r=>r.account==="E").length===1);await until(()=>[...timers.values()].some(r=>r.due-now<=60000));await advance(60000);await until(()=>snapshotLog.filter(r=>r.account==="E").length===2);await tick();await tick()});
  assert.equal(appendLog.filter(r=>r.account==="E").length,0);assert.equal(stateNow.counts.vocabulary,202);assert.equal(stateNow.pending.vocabulary,0);assert.equal(stateNow.status,"synced");
  assert.deepEqual(snapshotLog.filter(r=>r.account==="E").map(r=>r.reviews.length),[100,1]);
  assert.deepEqual(snapshotLog.filter(r=>r.account==="E").map(r=>r.rescue.length),[100,1]);
  await act(async()=>{await advance(300000);await tick()});assert.equal(snapshotLog.filter(r=>r.account==="E").length,2);
  // Genuine missing IDs should rotate through both segments, then stop after
  // bounded retry sweeps instead of endlessly polling a stale queue.
  globalThis.fixtureReviewRows.set("D",makeReviews(101));globalThis.fixtureRescueRows.set("D",makeRescue(101));
  await act(async()=>{globalThis.countAuth="D";rendered.update(tree())});
  await act(async()=>{await until(()=>snapshotLog.some(r=>r.account==="D"));await tick();await tick()});
  for(let i=0;i<7;i++){const before=snapshotLog.filter(r=>r.account==="D").length;await act(async()=>{await until(()=>[...timers.values()].some(r=>r.due-now<=300000));await advance(300000);await until(()=>snapshotLog.filter(r=>r.account==="D").length>before);await tick();await tick()});}
  const dLog=snapshotLog.filter(r=>r.account==="D");assert.equal(dLog.length,8);
  assert.deepEqual(dLog.map(r=>r.reviews.length),[100,1,100,1,100,1,100,1]);
  assert.deepEqual(dLog.map(r=>r.rescue.length),[100,1,100,1,100,1,100,1]);
  assert.equal(stateNow.status,"pending");assert.equal(stateNow.pending.vocabulary,202);
  await act(async()=>{await advance(300000);await tick()});assert.equal(snapshotLog.filter(r=>r.account==="D").length,8);
 }finally{
  if(rendered)await act(async()=>{rendered.unmount()});
  globalThis.setTimeout=originalSetTimeout;globalThis.clearTimeout=originalClearTimeout;Date.now=originalNow;delete globalThis.IS_REACT_ACT_ENVIRONMENT;
 }
});
