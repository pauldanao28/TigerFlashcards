import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import "fake-indexeddb/auto";
const source=name=>readFileSync(new URL("../src/lib/"+name+".ts",import.meta.url),"utf8");
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const moduleWith=(name,imports={})=>url(stripTypeScriptTypes(source(name)).replace(/(["'])\.\/([^"']+)\1/g,(all,q,path)=>imports[path]?JSON.stringify(imports[path]):all));
const model=moduleWith("routineCountModel"),db=moduleWith("routineCountIdb",{routineCountModel:model});
const clientUrl=moduleWith("routineCountClient",{routineCountModel:model,routineCountIdb:db});
const client=await import(clientUrl),rounds=await import(moduleWith("routineCountRound",{routineCountModel:model,routineCountClient:clientUrl}));
const {countIdb}=await import(db),{countDay}=await import(model);
const m=new Map();globalThis.window=new EventTarget();
globalThis.localStorage={get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};
const tick=()=>new Promise(r=>setImmediate(r));
test("transient IDB open failure preserves immutable accepted slot across UI advancement and reload",async()=>{
 client.bindCountAccount("A");
 const round=rounds.startRoutineRound("A"),day=countDay();
 const originalOpen=indexedDB.open.bind(indexedDB);let failed=false,reported;
 const report=new Promise(resolve=>window.addEventListener(client.COUNT_SOURCE_ERROR,event=>{reported=event.detail;resolve()},{once:true}));
 indexedDB.open=(...args)=>{if(!failed){failed=true;throw Error("transient IDB open failure")}return originalOpen(...args)};
 try{
  assert.equal(rounds.completeRoutineRound(round,"A",0,"grammar_quiz"),true);
  // Source already advanced, but the exact immutable receipt exists before
  // the asynchronous IDB failure is even observed.
  assert.equal(m.size,1);
  await report;assert.equal(reported.account,"A");assert.match(reported.message,/saved in recovery storage/);
  assert.equal(rounds.completeRoutineRound(round,"A",0,"grammar_quiz"),false);
  assert.equal((await countIdb("A").pending()).length,0);
  // Simulate reload with a fresh module singleton (memory journal gone).
  const reloaded=await import(clientUrl+"#reload");
  reloaded.bindCountAccount("B");await reloaded.drainRoutineCompletionRecovery("B",()=>true);
  assert.equal((await countIdb("B").pending()).length,0);assert.equal(m.size,1);
  reloaded.bindCountAccount("A");await reloaded.drainRoutineCompletionRecovery("A",()=>true);
  const rows=await countIdb("A").pending();assert.deepEqual(rows,[{source:"grammar_quiz",unit_id:round.id+":0",study_date:day}]);assert.equal(m.size,0);
  await reloaded.drainRoutineCompletionRecovery("A",()=>true);assert.equal((await countIdb("A").pending()).length,1);
  assert.equal(await reloaded.recordRoutineCompletion("A","grammar_quiz",round.id+":0",day),true);assert.equal((await countIdb("A").pending()).length,1);
  assert.equal(await reloaded.recordRoutineCompletion("B","grammar_quiz","wrong-account",day),false);
 }finally{indexedDB.open=originalOpen;client.bindCountAccount(null)}
});

test("when both local stores fail transiently, open-session retry retains original day and never replays the source",async()=>{
 client.bindCountAccount("memory-owner");
 const round=rounds.startRoutineRound("memory-owner"),day=countDay();
 const put=localStorage.setItem,transaction=IDBDatabase.prototype.transaction;let refused=false;
 localStorage.setItem=()=>{throw Error("temporary backup unavailable")};
 IDBDatabase.prototype.transaction=function(names,mode,...args){
  if(!refused&&names==="receipts"&&mode==="readwrite"){refused=true;throw Error("temporary IDB write failure")}
  return transaction.call(this,names,mode,...args);
 };
 let reported;
 const failure=new Promise(resolve=>window.addEventListener(client.COUNT_SOURCE_ERROR,event=>{reported=event.detail;resolve()},{once:true}));
 try{
  assert.equal(rounds.completeRoutineRound(round,"memory-owner",0,"sentence_speak"),true);await failure;
  assert.match(reported.message,/retained in memory/);assert.match(client.routineMemoryOnlyWarning("memory-owner"),/do not close/);assert.equal(client.routineMemoryOnlyWarning("other"),undefined);assert.equal(rounds.completeRoutineRound(round,"memory-owner",0,"sentence_speak"),false);
 }finally{localStorage.setItem=put;IDBDatabase.prototype.transaction=transaction;}
 assert.equal((await countIdb("memory-owner").pending()).length,0);
 client.bindCountAccount("other");assert.equal(client.routineMemoryOnlyWarning("memory-owner"),undefined);assert.equal(client.routineMemoryOnlyWarning("other"),undefined);
 client.bindCountAccount("memory-owner");assert.match(client.routineMemoryOnlyWarning("memory-owner"),/do not close/);
 await client.drainRoutineCompletionRecovery("memory-owner",()=>true);assert.equal(client.routineMemoryOnlyWarning("memory-owner"),undefined);
 assert.deepEqual(await countIdb("memory-owner").pending(),[{source:"sentence_speak",unit_id:round.id+":0",study_date:day}]);
 await client.drainRoutineCompletionRecovery("memory-owner",()=>true);assert.equal((await countIdb("memory-owner").pending()).length,1);
 client.bindCountAccount(null);
});

test("failed recovery cleanup retains source and a retry removes it without another completion",async()=>{
 client.bindCountAccount("cleanup-owner");
 const round=rounds.startRoutineRound("cleanup-owner"),day=countDay(),transaction=IDBDatabase.prototype.transaction;let refused=false;
 IDBDatabase.prototype.transaction=function(names,mode,...args){if(!refused&&names==="receipts"&&mode==="readwrite"){refused=true;throw Error("temporary IDB failure")}return transaction.call(this,names,mode,...args)};
 try{assert.equal(await client.recordRoutineCompletion("cleanup-owner","kana",round.id+":0",day),true)}finally{IDBDatabase.prototype.transaction=transaction;}
 const remove=localStorage.removeItem;localStorage.removeItem=()=>{throw Error("cleanup blocked")};
 try{await assert.rejects(client.drainRoutineCompletionRecovery("cleanup-owner",()=>true),/cleanup is temporarily unavailable/)}finally{localStorage.removeItem=remove;}
 assert.equal((await countIdb("cleanup-owner").pending()).length,1);assert([...m.keys()].some(k=>k.startsWith("flashkado-count-recovery-v1:cleanup-owner:")));
 await client.drainRoutineCompletionRecovery("cleanup-owner",()=>true);
 assert.equal((await countIdb("cleanup-owner").pending()).length,1);assert(![...m.keys()].some(k=>k.startsWith("flashkado-count-recovery-v1:cleanup-owner:")));
 client.bindCountAccount(null);
});

test("warning remains until every exact memory-only receipt is durable, even if one recovers first",async()=>{
 client.bindCountAccount("multi-owner");const day=countDay(),put=localStorage.setItem,transaction=IDBDatabase.prototype.transaction;
 localStorage.setItem=()=>{throw Error("backup unavailable")};
 IDBDatabase.prototype.transaction=function(names,mode,...args){if(names==="receipts"&&mode==="readwrite")throw Error("IDB unavailable");return transaction.call(this,names,mode,...args)};
 try{assert.equal(await client.recordRoutineCompletion("multi-owner","kana","one",day),false);assert.equal(await client.recordRoutineCompletion("multi-owner","kana","two",day),false)}
 finally{localStorage.setItem=put;IDBDatabase.prototype.transaction=transaction}
 assert.match(client.routineMemoryOnlyWarning("multi-owner"),/do not close/);
 let writes=0;
 IDBDatabase.prototype.transaction=function(names,mode,...args){if(names==="receipts"&&mode==="readwrite"&&++writes===2)throw Error("second receipt still unavailable");return transaction.call(this,names,mode,...args)};
 try{await assert.rejects(client.drainRoutineCompletionRecovery("multi-owner",()=>true),/second receipt still unavailable/)}
 finally{IDBDatabase.prototype.transaction=transaction}
 assert.equal((await countIdb("multi-owner").pending()).length,1);assert.match(client.routineMemoryOnlyWarning("multi-owner"),/do not close/);
 await client.drainRoutineCompletionRecovery("multi-owner",()=>true);
 assert.equal((await countIdb("multi-owner").pending()).length,2);assert.equal(client.routineMemoryOnlyWarning("multi-owner"),undefined);
 client.bindCountAccount(null);
});
