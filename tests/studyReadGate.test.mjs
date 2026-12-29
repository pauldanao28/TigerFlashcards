import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStudyReadGate,STUDY_DECK_TTL_MS,STUDY_RETENTION_TTL_MS,studyDeckScope,assertStudyReadCurrent,withStudyReadTimeout,readStudyPages,studyDeckMarkerKey,studyDeckSnapshotFresh,signalStudyDeckMutation,readStudyDeckMarker,STUDY_DECK_MUTATION_EVENT } from "../src/lib/studyReadGate.ts";

test("closed Insights performs no aggregate; explicit opening, overlapping opens and TTL coalesce",()=>{
  let now=0,calls=0;const gate=createStudyReadGate(()=>now);
  // Reviews only mark dirty; no begin/read occurs while Insights is closed.
  for(let i=0;i<100;i++)gate.invalidate("a");
  assert.equal(calls,0);
  const open=force=>{const ticket=gate.begin("a",STUDY_RETENTION_TTL_MS,force,true);if(ticket)calls++;return ticket;};
  const first=open(true);assert.ok(first);assert.equal(open(true),null);assert.equal(calls,1);
  gate.finish(first,true);
  for(let i=0;i<100;i++){gate.invalidate("a");now+=100;assert.equal(open(false),null);}
  assert.equal(calls,1);
  const reopened=open(true);assert.ok(reopened);gate.finish(reopened,true);assert.equal(calls,2);
  now+=STUDY_RETENTION_TTL_MS;assert.ok(open(false));assert.equal(calls,3);
});
test("user/deck single flight, TTL, forced retry and explicit mutation freshness",()=>{
  let now=0;const gate=createStudyReadGate(()=>now),scope=studyDeckScope("a","d");
  const initial=gate.begin(scope,STUDY_DECK_TTL_MS);assert.ok(initial);
  assert.equal(gate.begin(scope,STUDY_DECK_TTL_MS),null);
  assert.equal(gate.begin(scope,STUDY_DECK_TTL_MS,true),null);
  assert.equal(gate.finish(initial,true),true);
  now+=1000;assert.equal(gate.begin(scope,STUDY_DECK_TTL_MS),null);
  gate.invalidate(scope,true);
  const mutation=gate.begin(scope,STUDY_DECK_TTL_MS);assert.ok(mutation);
  gate.finish(mutation,true);
  assert.equal(gate.begin(scope,STUDY_DECK_TTL_MS),null);
  const retry=gate.begin(scope,STUDY_DECK_TTL_MS,true);assert.ok(retry);
  gate.finish(retry,false);assert.ok(gate.begin(scope,STUDY_DECK_TTL_MS,true));
  assert.notEqual(studyDeckMarkerKey("a"),studyDeckMarkerKey("b"));
});
test("1200 and 2500 cards preserve full deck size; one request per 1000 page",async()=>{
  for (const total of [1200,2500]){
    const gate=createStudyReadGate(),ticket=gate.begin(studyDeckScope("a","d"),0);let reads=[];
    const rows=await readStudyPages(async(from,size)=>{reads.push(from);return Array.from({length:Math.min(size,total-from)},(_,i)=>from+i);},ticket.controller.signal,()=>gate.isCurrent(ticket));
    assert.equal(rows.length,total);assert.equal(new Set(rows).size,total);
    assert.deepEqual(reads,total===1200?[0,1000]:[0,1000,2000]);
    assert.ok(gate.finish(ticket,true));
  }
});
test("account switch aborts outstanding page and never continues old scope or commits old results",async()=>{
  let release;const blocker=new Promise(resolve=>{release=resolve}),gate=createStudyReadGate(),old=gate.begin(studyDeckScope("a","d"),0);
  let reads=0;const pending=readStudyPages(async()=>{reads++;await blocker;return Array(1000).fill(0);},old.controller.signal,()=>gate.isCurrent(old),1000,0);
  const next=gate.begin(studyDeckScope("b","new"),0);assert.ok(next);assert.equal(old.controller.signal.aborted,true);release();
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(reads,1);assert.equal(gate.finish(old,true),false);assert.ok(gate.isCurrent(next));
});
test("mutation cancels stale inflight pages; retries stop on revoke; failures don't update TTL",async()=>{
  const gate=createStudyReadGate(),scope=studyDeckScope("a","d"),ticket=gate.begin(scope,1000);let count=0;
  const rows=await readStudyPages(async()=>{if(++count<3)throw new Error("temporary");return [1,2];},ticket.controller.signal,()=>gate.isCurrent(ticket),1000,0);
  assert.deepEqual(rows,[1,2]);assert.equal(count,3);
  gate.invalidate(scope,true);
  assert.equal(ticket.controller.signal.aborted,true);assert.equal(gate.finish(ticket,true),false);
  const next=gate.begin(scope,1000);assert.ok(next);
  await assert.rejects(readStudyPages(async()=>{gate.invalidate(scope,true);throw new Error("old");},next.controller.signal,()=>gate.isCurrent(next),1000,0),{name:"AbortError"});
  assert.ok(gate.begin(scope,1000));
});
test("child request immediately observes parent abort",async()=>{
  const parent=new AbortController();let child;
  const pending=withStudyReadTimeout(parent.signal,20000,signal=>{child=signal;return new Promise((resolve,reject)=>signal.addEventListener("abort",()=>reject(new DOMException("abort","AbortError"))));});
  parent.abort();assert.equal(child.aborted,true);await assert.rejects(pending,{name:"AbortError"});
});
test("module deck freshness survives route remount only for exact account/deck and mutation marker",()=>{
  const scope=studyDeckScope("a","d"),record={scope,marker:"1",fetchedAt:1000};
  assert.equal(studyDeckSnapshotFresh(record,scope,"1",2000),true);
  assert.equal(studyDeckSnapshotFresh(record,studyDeckScope("b","d"),"1",2000),false);
  assert.equal(studyDeckSnapshotFresh(record,scope,"2",2000),false);
  assert.equal(studyDeckSnapshotFresh(record,scope,"1",1000+STUDY_DECK_TTL_MS),false);
});
test("explicit mutation dispatch remains available when localStorage write fails",()=>{
  const beforeWindow=globalThis.window,beforeStorage=globalThis.localStorage;
  let event;
  try{
    globalThis.window={dispatchEvent:e=>{event=e}};
    globalThis.localStorage={setItem(){throw new Error("storage unavailable")}};
    signalStudyDeckMutation("account");
    assert.equal(event.type,STUDY_DECK_MUTATION_EVENT);
    assert.equal(event.detail.userId,"account");
  }finally{globalThis.window=beforeWindow;globalThis.localStorage=beforeStorage;}
});
test("unmounted Study invalidates warm deck on Cards mutation with denied storage, scoped to account",()=>{
  const beforeWindow=globalThis.window,beforeStorage=globalThis.localStorage;
  try{
    globalThis.window={dispatchEvent(){}}; // No Study listener mounted.
    globalThis.localStorage={setItem(){throw Error("denied")},getItem(){throw Error("denied")}};
    const scope=studyDeckScope("route-account","deck");
    const prior=readStudyDeckMarker("route-account");
    const other=readStudyDeckMarker("other-account");
    const record={scope,marker:prior,fetchedAt:1000};
    assert.equal(studyDeckSnapshotFresh(record,scope,prior,2000),true);
    signalStudyDeckMutation("route-account");
    const remountMarker=readStudyDeckMarker("route-account");
    assert.equal(studyDeckSnapshotFresh(record,scope,remountMarker,2000),false);
    assert.equal(readStudyDeckMarker("other-account"),other);
    const remountGate=createStudyReadGate(()=>2000);
    const read=remountGate.begin(scope,STUDY_DECK_TTL_MS);
    assert.ok(read);assert.ok(remountGate.finish(read,true));
    assert.equal(remountGate.begin(scope,STUDY_DECK_TTL_MS),null);
    const refreshed={scope,marker:remountMarker,fetchedAt:2000};
    assert.equal(studyDeckSnapshotFresh(refreshed,scope,readStudyDeckMarker("route-account"),2001),true);
    signalStudyDeckMutation("route-account");
    assert.equal(studyDeckSnapshotFresh(refreshed,scope,readStudyDeckMarker("route-account"),2001),false);
  }finally{globalThis.window=beforeWindow;globalThis.localStorage=beforeStorage;}
});
test("persisted cross-tab mutation remains visible even after an in-memory mutation",()=>{
  const beforeWindow=globalThis.window,beforeStorage=globalThis.localStorage;
  const persisted=new Map();
  try{
    globalThis.window={dispatchEvent(){}};
    globalThis.localStorage={setItem:(k,v)=>persisted.set(k,v),getItem:k=>persisted.get(k)??null};
    signalStudyDeckMutation("cross-tab-account");
    const marker=readStudyDeckMarker("cross-tab-account");
    const scope=studyDeckScope("cross-tab-account","deck");
    const record={scope,marker,fetchedAt:1000};
    persisted.set(studyDeckMarkerKey("cross-tab-account"),"other-tab");
    assert.equal(studyDeckSnapshotFresh(record,scope,readStudyDeckMarker("cross-tab-account"),1001),false);
    assert.equal(readStudyDeckMarker("cross-tab-other"),JSON.stringify(["",""]));
  }finally{globalThis.window=beforeWindow;globalThis.localStorage=beforeStorage;}
});
test("Study wiring keeps writes, explicit fresh Insights, local queue merge, full deck and mutation invalidation",()=>{
  const app=readFileSync(new URL("../src/components/StudyView.tsx",import.meta.url),"utf8");
  const stats=readFileSync(new URL("../src/app/stats/page.tsx",import.meta.url),"utf8");
  assert.equal((app.match(/rpc\("get_study_retention"\)/g)||[]).length,1);
  assert.ok(app.includes("if(!active||!showMobileInsights||!user?.id)return"));
  assert.ok(app.includes("void refreshReturnRetention(true)"));
  const grade=app.slice(app.indexOf("const handleScore"),app.indexOf("// Add the dependencies used inside the function"));
  assert.ok(grade.includes("enqueueReview(user.id, currentCard.id, mode, isPass)"));
  assert.ok(grade.includes("flushReviewQueue(user.id)"));
  assert.ok(grade.includes("beginGradeWrite(scoreScope,{user_id:user.id"));
  assert.ok(app.includes("upsertScoreOrQueue(payload.user_id,payload,canSend)"));
  assert.ok(grade.includes("if(flushed>0)markRetentionDirty(user.id)"));
  assert.doesNotMatch(grade,/refreshReturnRetention\(/);
  assert.ok(app.includes("readStudyPages(fetchPage,signal,stillLive,PAGE_SIZE)"));
  assert.ok(app.includes("gate.begin(scope,STUDY_DECK_TTL_MS,force)"));
  assert.ok(app.includes("_studyScoreFence.deferIfPending(scope,force)"));assert.ok(app.includes("studyDeckSnapshotFresh(_studyDeckFresh,scope,marker)"));
  assert.ok(app.includes("readScoreQueue(user.id)"));
  assert.ok(app.includes("const fresh = flattened.find((c) => c.id === prev.id)"));
  assert.ok(app.includes("gate.invalidate(scope,true)"));
  assert.ok(app.includes("signalStudyDeckMutation(user.id)"));
  assert.ok(stats.includes("signalStudyDeckMutation(user.id)"));
  assert.ok(app.includes("deckOwnerRef.current!==user.id"));
});
