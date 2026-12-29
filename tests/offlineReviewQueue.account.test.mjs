import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const source=name=>readFileSync(new URL("../src/lib/"+name+".ts",import.meta.url),"utf8");
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const daily=url(stripTypeScriptTypes(source("dailyStudyGoal"))),critical=url(stripTypeScriptTypes(source("cardsCriticalRead")));
let current="A",tokenSerial=1,gate=null,preflight=null,sent=[],server=new Set(),fail=false,readHook=null;
const subscriptions=new Set(),storage=new Map();
globalThis.window=new EventTarget();
Object.defineProperty(globalThis,"navigator",{value:{onLine:true},configurable:true});
globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
const session=()=>current?{user:{id:current},access_token:current+"-"+tokenSerial,expires_at:Math.floor(Date.now()/1000)+3600}:null;
const switchTo=(id,event="SIGNED_IN")=>{current=id;for(const cb of subscriptions)cb(event,session())};
globalThis.queueMock={
 auth:{
  onAuthStateChange(cb){subscriptions.add(cb);return {data:{subscription:{unsubscribe(){subscriptions.delete(cb)}}}}},
  async getSession(){if(readHook)await readHook();return {data:{session:session()},error:null}}
 },
 rpc(){throw Error("Unscoped RPC must never be called")}
};
globalThis.scopedQueueMock=accessToken=>({
 rpc(name,args){return {abortSignal:async(_signal)=>{
  if(preflight){const wait=preflight;preflight=null;wait.entered();await wait.promise;}
  const jwt=await accessToken();sent.push({jwt,args,name});
  if(gate){const wait=gate;gate=null;await wait.promise;}
  if(fail)return {error:{message:"fixture failure"}};
  server.add(jwt.split("-")[0]+":"+args.p_event_id);
  return {error:null};
 }}}
});
const backend=url("export const supabase=globalThis.queueMock;export const createScopedReadClient=globalThis.scopedQueueMock;");
const notifications=url("export function countSourceChanged(account){globalThis.window.dispatchEvent(new CustomEvent(\"flashkado:count-source-updated\", {detail:{account}}))}");
const code=stripTypeScriptTypes(source("offlineReviewQueue")).replace('"@/lib/supabase"',JSON.stringify(backend)).replace('"@/lib/cardsCriticalRead"',JSON.stringify(critical)).replace('"@/lib/dailyStudyGoal"',JSON.stringify(daily)).replace('"@/lib/routineCountClient"',JSON.stringify(notifications));
const q=await import(url(code)),goals=await import(daily);
const next=()=>new Promise(resolve=>setImmediate(resolve));
const reset=()=>{storage.clear();sent=[];server.clear();current="A";tokenSerial=1;gate=null;preflight=null;fail=false;readHook=null;assert.equal(subscriptions.size,0)};
test("wrong account before RPC leaves original immutable event and no false goal",async()=>{
 reset();q.enqueueReview("A","c","jp_to_en",true);switchTo("B");
 assert.deepEqual(await q.flushReviewQueue("A"),{flushed:0,remaining:1});
 assert.equal(sent.length,0);assert.deepEqual(goals.readStudyGoalIds("A",goals.studyGoalDay()),[]);assert.equal(subscriptions.size,0);
});
test("switch after scoped client setup but before transport token lookup cannot send under new JWT",async()=>{
 reset();q.enqueueReview("A","c","jp_to_en",true);
 let release,entered;const promise=new Promise(r=>{release=r}),started=new Promise(r=>{entered=r});
 preflight={promise,entered};const work=q.flushReviewQueue("A");
 await started;switchTo("B");release();
 assert.deepEqual(await work,{flushed:0,remaining:1});assert.equal(sent.length,0);assert.deepEqual(goals.readStudyGoalIds("A",goals.studyGoalDay()),[]);assert.equal(subscriptions.size,0);
});
test("A to B to A while RPC pending cannot confirm late ACK; retry same A UUID exactly once",async()=>{
 reset();q.enqueueReview("A","c","jp_to_en",true);
 const id=q.readReviewQueue("A")[0].id;
 let release;const promise=new Promise(r=>{release=r});gate={promise};
 const flight=q.flushReviewQueue("A");while(!sent.length)await next();
 assert.equal(sent[0].jwt,"A-1");
 switchTo("B");switchTo("A");release();
 assert.deepEqual(await flight,{flushed:0,remaining:1});
 assert.equal(q.readReviewQueue("A")[0].id,id);assert.deepEqual(goals.readStudyGoalIds("A",goals.studyGoalDay()),[]);
 assert.deepEqual(await q.flushReviewQueue("A"),{flushed:1,remaining:0});assert.equal(server.size,1);assert.equal(sent[1].args.p_event_id,id);assert.equal(sent[1].jwt,"A-1");
 assert.deepEqual(goals.readStudyGoalIds("A",goals.studyGoalDay()),[id]);assert.equal(subscriptions.size,0);
});
test("each RPC verifies current owner and retains second event when identity changes between events",async()=>{
 reset();q.enqueueReview("A","c","en_to_jp",true);q.enqueueReview("A","d","jp_to_en",true);
 const second=q.readReviewQueue("A")[1].id;
 let reads=0;readHook=async()=>{if(++reads===3)switchTo("B")};
 const result=await q.flushReviewQueue("A");assert.deepEqual(result,{flushed:1,remaining:1});
 assert.equal(sent.length,1);assert.equal(sent[0].jwt,"A-1");assert.equal(q.readReviewQueue("A")[0].id,second);assert.equal(subscriptions.size,0);
});
test("same-account refresh and appended event preserved; failed ACK retained; idle/offline no send",async()=>{
 reset();q.enqueueReview("A","c","jp_to_en",false);let release;const promise=new Promise(r=>{release=r});gate={promise};
 const a=q.flushReviewQueue("A"),b=q.flushReviewQueue("A");assert.equal(a,b);while(!sent.length)await next();
 tokenSerial=2;switchTo("A","TOKEN_REFRESHED");q.enqueueReview("A","d","jp_to_en",true);release();
 assert.deepEqual(await a,{flushed:1,remaining:1});assert.equal(sent.length,1);
 fail=true;assert.deepEqual(await q.flushReviewQueue("A"),{flushed:0,remaining:1});assert.equal(sent[1].jwt,"A-2");
 navigator.onLine=false;assert.deepEqual(await q.flushReviewQueue("A"),{flushed:0,remaining:1});assert.equal(sent.length,2);
 navigator.onLine=true;fail=false;assert.deepEqual(await q.flushReviewQueue("A"),{flushed:1,remaining:0});
 assert.deepEqual(await q.flushReviewQueue("A"),{flushed:0,remaining:0});assert.equal(sent.length,3);assert.equal(subscriptions.size,0);
});
