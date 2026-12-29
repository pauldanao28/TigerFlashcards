import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {createStudyScoreFence,createStudyScoreWriteSequencer} from "../src/lib/studyScoreFence.ts";
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const scope=(u="a",d="d")=>JSON.stringify([u,d]);
const payload=(n,u="a",card="c",reflex=false)=>({user_id:u,card_id:card,scores_json:{jp_to_en:{pass:n,fail:0,total:n,percent:n?100:0},en_to_jp:{pass:0,fail:0,total:0,percent:0}},updated_at:new Date(1000+n*1000).toISOString(),...(reflex?{reflex_time_total_ms:n*500,reflex_attempts:n}:{})});
test("delayed grade + focus defers a due read and stale server 0 never replaces optimistic score 1",()=>{
  const fence=createStudyScoreFence(),ticket=fence.begin(scope(),payload(1));
  assert.equal(fence.hasPending(scope()),true);
  assert.equal(fence.deferIfPending(scope()),true);
  assert.deepEqual(fence.resolve(scope(),"c",payload(0),undefined),ticket.payload);
  assert.deepEqual(fence.settle(ticket),{refresh:true,force:false});
  assert.equal(fence.hasPending(scope()),false);
  assert.deepEqual(fence.resolve(scope(),"c",payload(0),undefined),ticket.payload);
  assert.equal(fence.resolve(scope(),"c",payload(1),undefined),undefined);
  assert.equal(fence.latest(scope(),"c"),undefined);
});
test("normal successful grade without a due read requires zero additional deck reads; offline/failed queue still protects local score",()=>{
  const fence=createStudyScoreFence(),ticket=fence.begin(scope(),payload(1));
  assert.deepEqual(fence.settle(ticket),{refresh:false,force:false});
  assert.deepEqual(fence.resolve(scope(),"c",payload(0),undefined),ticket.payload);
  assert.deepEqual(fence.resolve(scope(),"c",payload(0),payload(1)),ticket.payload);
  // Once queue settles and server reflects the score, the overlay retires.
  assert.equal(fence.resolve(scope(),"c",payload(1),undefined),undefined);
});
test("two grades maintain newest count and reflex data, one deferred refresh after both settle",()=>{
  const fence=createStudyScoreFence(),first=fence.begin(scope(),payload(1,"a","c",true)),second=fence.begin(scope(),payload(2));
  assert.equal(fence.latest(scope(),"c").scores_json.jp_to_en.total,2);
  assert.equal(fence.latest(scope(),"c").reflex_attempts,1);
  fence.deferIfPending(scope(),false);fence.deferIfPending(scope(),true);
  assert.deepEqual(fence.settle(first),{refresh:false,force:false});
  assert.equal(fence.resolve(scope(),"c",payload(1),payload(1)).scores_json.jp_to_en.total,2);
  assert.deepEqual(fence.settle(second),{refresh:true,force:true});
  assert.equal(fence.resolve(scope(),"c",payload(1),undefined).scores_json.jp_to_en.total,2);
  assert.equal(fence.resolve(scope(),"c",{...payload(2),reflex_attempts:1,reflex_time_total_ms:500},undefined),undefined);
});
test("same card ID in another account/deck never receives optimistic overlay",()=>{
  const fence=createStudyScoreFence(),old=fence.begin(scope("a","d"),payload(1));
  assert.equal(fence.hasPending(scope("b","d")),false);
  assert.equal(fence.resolve(scope("b","d"),"c",payload(0,"b"),undefined),undefined);
  assert.equal(fence.resolve(scope("a","new"),"c",payload(0),undefined),undefined);
  assert.deepEqual(fence.settle(old),{refresh:false,force:false});
});
test("same-card operations are strictly sequenced while independent cards may write concurrently",async()=>{
  const gate=createStudyScoreWriteSequencer(),first=deferred(),order=[];
  const a=gate.run("a","c",async()=>{order.push("1");await first.promise;order.push("1 done");});
  const b=gate.run("a","c",async()=>{order.push("2");});
  const other=gate.run("a","d",async()=>{order.push("other");});
  await other;assert.deepEqual(order,["1","other"]);first.resolve();await Promise.all([a,b]);assert.deepEqual(order,["1","other","1 done","2"]);
});
const mem=new Map(),fakeCalls=[];
const mock={from(table){assert.equal(table,"user_scores");return {upsert(row){return {abortSignal(signal){
  const d=deferred();fakeCalls.push({row,signal,d});return d.promise;
}}}};}};
const url=s=>"data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(s)).toString("base64");
const helperSource=readFileSync(new URL("../src/lib/studyScoreFence.ts",import.meta.url),"utf8");
const queueSource=readFileSync(new URL("../src/lib/offlineScoreQueue.ts",import.meta.url),"utf8");
const queueUrl=url(queueSource.replace('"@/lib/supabase"',JSON.stringify(url("export const supabase=globalThis.__scoreQueueMock"))).replace('"@/lib/studyScoreFence"',JSON.stringify(url(helperSource))));
globalThis.__scoreQueueMock=mock;
globalThis.window={};globalThis.localStorage={getItem:key=>mem.get(key)??null,setItem:(key,value)=>mem.set(key,value),removeItem:key=>mem.delete(key)};
Object.defineProperty(globalThis,"navigator",{value:{onLine:true},configurable:true});
const {upsertScoreOrQueue,flushScoreQueue,readScoreQueue}=await import(queueUrl);
test("actual delayed grade upserts serialize and a failed older queued write cannot replay after newer success",async()=>{
  fakeCalls.length=0;
  const one=upsertScoreOrQueue("u1",payload(1,"u1","c",true));
  const two=upsertScoreOrQueue("u1",payload(2,"u1"));
  await tick();assert.equal(fakeCalls.length,1);
  fakeCalls[0].d.resolve({error:{message:"offline"}});
  await one;await tick();assert.equal(fakeCalls.length,2);
  assert.equal(fakeCalls[1].row.scores_json.jp_to_en.total,2);
  assert.equal(fakeCalls[1].row.reflex_attempts,1);
  fakeCalls[1].d.resolve({error:null});await two;await tick();
  assert.equal(fakeCalls.length,2);assert.equal(readScoreQueue("u1").length,0);
});
test("identity switch while same-card write waits keeps old second grade queued; offline flush retries after account returns",async()=>{
  fakeCalls.length=0;let current=true;
  const one=upsertScoreOrQueue("u2",payload(1,"u2"),()=>current);
  const two=upsertScoreOrQueue("u2",payload(2,"u2"),()=>current);
  await tick();assert.equal(fakeCalls.length,1);current=false;
  fakeCalls[0].d.resolve({error:null});await one;const result=await two;
  assert.equal(result.queued,true);assert.equal(fakeCalls.length,1);
  assert.equal(readScoreQueue("u2")[0].payload.scores_json.jp_to_en.total,2);
  await flushScoreQueue("u2",()=>current);assert.equal(fakeCalls.length,1);
  current=true;const flush=flushScoreQueue("u2",()=>current);await tick();assert.equal(fakeCalls.length,2);
  fakeCalls[1].d.resolve({error:null});assert.equal((await flush).flushed,1);assert.equal(readScoreQueue("u2").length,0);
});
test("offline score writes coalesce as before; in-flight queue flush precedes newer direct write",async()=>{
  fakeCalls.length=0;navigator.onLine=false;
  assert.equal((await upsertScoreOrQueue("u3",payload(1,"u3"))).queued,true);
  assert.equal((await upsertScoreOrQueue("u3",payload(2,"u3"))).queued,true);
  assert.equal(fakeCalls.length,0);assert.equal(readScoreQueue("u3").length,1);
  navigator.onLine=true;
  const flush=flushScoreQueue("u3");await tick();assert.equal(fakeCalls.length,1);
  const direct=upsertScoreOrQueue("u3",payload(3,"u3"));await tick();assert.equal(fakeCalls.length,1);
  fakeCalls[0].d.resolve({error:null});await flush;await tick();assert.equal(fakeCalls.length,2);
  fakeCalls[1].d.resolve({error:null});await direct;await tick();
  assert.equal(fakeCalls.length,2);assert.equal(readScoreQueue("u3").length,0);
});
test("Study wires grade fence before local scoring and explicit events force invalidation even without storage marker",()=>{
  const ui=readFileSync(new URL("../src/components/StudyView.tsx",import.meta.url),"utf8");
  const gate=readFileSync(new URL("../src/lib/studyReadGate.ts",import.meta.url),"utf8");
  const grade=ui.slice(ui.indexOf("const handleScore"),ui.indexOf("// Add the dependencies used inside the function"));
  assert.ok(grade.indexOf("beginGradeWrite(scoreScope")<grade.indexOf("setCards(updatedCards)"));
  assert.doesNotMatch(grade,/invalidateDeckForAccount\(user.id\)/);
  assert.ok(ui.includes("_studyScoreFence.deferIfPending(scope,force)"));
  assert.ok(ui.includes("_studyScoreFence.resolve(scope,card.id,server,pendingByCard.get(card.id))"));
  const event=ui.slice(ui.indexOf("const onMutation="),ui.indexOf("const onStorage="));
  assert.ok(event.includes("invalidateDeckForAccount(user.id);void fetchInitialData(true)"));
  assert.ok(gate.indexOf("window.dispatchEvent")>gate.indexOf("catch{}"));
});
