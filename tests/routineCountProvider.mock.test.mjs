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
const reviews=url("export function readReviewQueue(){return []}");
const rescue=url("export function createWeakRescueOutbox(){return {list:()=>[]}}");
const rescueEvents=url("export const WEAK_RESCUE_UPDATED='fixture-rescue'");
const providerUrl=moduleWith("context/RoutineCountContext.tsx",{
 "react":pathToFileURL(require.resolve("react")).href,"react/jsx-runtime":pathToFileURL(require.resolve("react/jsx-runtime")).href,
 "@/context/AuthContext":auth,"@/lib/routineCountModel":model,"@/lib/routineCountIdb":countStore,"@/lib/readAloudSyncOutbox":outbox,
 "@/lib/readAloudRoutineBridge":bridge,"@/lib/routineCountTransport":lane,"@/lib/routineCountClient":countClient,"@/lib/offlineReviewQueue":reviews,
 "@/lib/weakRescueOutbox":rescue,"@/lib/weakRescueClient":rescueEvents,
});
const {countReceiptKey,countDay,COUNT_TARGETS,COUNT_SOURCES}=await import(model),{countIdb}=await import(countStore);
const {recordRoutineCompletion}=await import(countClient);
const remote=new Map(),appendLog=[],snapshotLog=[];let failNext=false,holdAppend=null;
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
 },async snapshot(day,receipts){
   snapshotLog.push({account,day});const counts={vocabulary:0,grammar:0,reading:0,listening:0,speaking:0};
   for(const value of table().values())if(value.study_date===day)counts[COUNT_SOURCES[value.source]]++;
   return {counts,receipts:receipts.flatMap(r=>table().has(countReceiptKey(r))?[table().get(countReceiptKey(r))]:[]),reviews:[],rescue:[],targets:null};
 },async saveTargets(v){return {...v,revision:1}}};
};
const {RoutineCountProvider,useRoutineCount}=await import(providerUrl);
const originalSetTimeout=globalThis.setTimeout,originalClearTimeout=globalThis.clearTimeout,originalNow=Date.now;
let now=originalNow(),serial=0;const timers=new Map();
globalThis.setTimeout=(fn,delay=0,...args)=>{if(delay<1000)return originalSetTimeout(fn,delay,...args);const id=++serial;timers.set(id,{fn:()=>fn(...args),due:now+delay});return id};
globalThis.clearTimeout=id=>{if(typeof id==="number"&&timers.has(id))timers.delete(id);else originalClearTimeout(id)};
Date.now=()=>now;
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
globalThis.window=new EventTarget();globalThis.document=new EventTarget();
Object.defineProperty(globalThis,"navigator",{value:{onLine:true},configurable:true});
const storage=new Map();
globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(what){for(let i=0;i<100;i++){if(what())return;await tick()}assert(what(),"mounted state did not settle")}
async function advance(ms){now+=ms;const ready=[...timers].filter(([,r])=>r.due<=now);for(const [id,r] of ready){timers.delete(id);r.fn()}await tick()}
let rendered,stateNow;
function Probe(){stateNow=useRoutineCount();return null}
const tree=()=>React.createElement(RoutineCountProvider,null,React.createElement(Probe));

test("mounted provider batches actual receipt journal, offline retry, account-generation late ACK",async()=>{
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
 }finally{
  if(rendered)await act(async()=>{rendered.unmount()});
  globalThis.setTimeout=originalSetTimeout;globalThis.clearTimeout=originalClearTimeout;Date.now=originalNow;delete globalThis.IS_REACT_ACT_ENVIRONMENT;
 }
});
