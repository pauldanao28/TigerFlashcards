import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const source=name=>readFileSync(new URL("../src/lib/"+name+".ts",import.meta.url),"utf8");
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const moduleWith=(name,imports={})=>url(stripTypeScriptTypes(source(name)).replace(/(["'])\.\/([^"']+)\1/g,(all,q,path)=>imports[path]?JSON.stringify(imports[path]):all));
const daily=moduleWith("dailyStudyGoal"),activity=moduleWith("activityReadCache"),model=moduleWith("weakRescueProgress",{dailyStudyGoal:daily}),outbox=moduleWith("weakRescueOutbox",{weakRescueProgress:model});
let remote={eligible_ids:["a","b","c"],completed_ids:["a"]},reads=0,recurringReads=0,writes=0,tokenUser="A",fail=false;
const rows=new Map();
globalThis.rescueMockClient={
 rpc(name){return {abortSignal:async()=>{if(name==="weak_rescue_progress"){reads++;return {data:[remote]}}recurringReads++;return {data:[]}}}},
 from(){return {upsert(input){return {abortSignal:async()=>{writes++;if(fail)throw Error("offline");for(const row of input)if(!rows.has(row.round_id))rows.set(row.round_id,row);return {error:null}}}},
 select(){return {eq(){return {in(_key,ids){return {abortSignal:async()=>({data:ids.map(id=>rows.get(id)).filter(Boolean)})}}}}}}}}
};
const supabase=url("export function createScopedReadClient(){return globalThis.rescueMockClient}");
const transport=moduleWith("weakRescueSupabase",{supabase,weakRescueProgress:model,weakRescueOutbox:outbox});
const client=await import(moduleWith("weakRescueClient",{activityReadCache:activity,supabase,weakRescueOutbox:outbox,weakRescueProgress:model,weakRescueSupabase:transport}));
const m=new Map(),events=[];
Object.defineProperty(globalThis,"localStorage",{value:{get length(){return m.size},key(i){return [...m.keys()][i]??null},getItem(k){return m.get(k)??null},setItem(k,v){m.set(k,v)},removeItem(k){m.delete(k)}},configurable:true});
Object.defineProperty(globalThis,"navigator",{value:{onLine:true},configurable:true});
globalThis.window={dispatchEvent(event){events.push(event.detail)}};
const token=async()=>{if(tokenUser!=="A")throw Error("changed");return "fixture"};
const day="2026-12-29";
const round={round_id:"r1",study_date:day,completed_card_ids:["b","deleted"],wrong_pairs:[{card_id:"b",choice:"wrong"}]};
test("shared coherent badge/quiz count, bounded exact ACK, offline/identity and stale day",async()=>{
 localStorage.setItem("flashkado-rescue-completed-A-"+day,JSON.stringify(["c","unrelated"]));
 const one=await client.readWeakRescueProgress("A",day,token),again=await client.readWeakRescueProgress("A",day,token);
 assert.equal(reads,1);assert.equal(one.total,3);assert.deepEqual(again.remaining,["b"]);
 client.saveWeakRescueRound("A",round);assert.equal(writes,0);assert.equal(client.countPendingRescueRounds("A"),1);
 const local=await client.readWeakRescueProgress("A",day,token);assert.equal(local.practised,3);assert.equal(local.pending,2);assert.equal(local.total,3);assert.equal(client.countPendingRescueRounds("B"),0);
 navigator.onLine=false;assert.equal(await client.flushWeakRescueRounds("A",token,()=>true),0);assert.equal(writes,0);
 navigator.onLine=true;fail=true;await assert.rejects(client.flushWeakRescueRounds("A",token,()=>true),/offline/);assert.equal(client.countPendingRescueRounds("A"),1);
 fail=false;remote={eligible_ids:["a","b","c"],completed_ids:["a","b"]};
 const a=client.flushWeakRescueRounds("A",token,()=>true),b=client.flushWeakRescueRounds("A",token,()=>true);assert.equal(a,b);assert.equal(await a,1);assert.equal(writes,2);
 assert.equal(client.countPendingRescueRounds("A"),0);assert.equal(await client.flushWeakRescueRounds("A",token,()=>true),0);assert.equal(writes,2);
 const saved=await client.readWeakRescueProgress("A",day,token);assert.equal(saved.confirmed,2);assert.equal(saved.pending,1);assert.equal(saved.remaining.length,0);
 await client.readWeakRescueRecurring("A",day,token);await client.readWeakRescueRecurring("A",day,token);assert.equal(recurringReads,1);
 tokenUser="B";await assert.rejects(client.readWeakRescueProgress("A",day,token),/changed/);
 tokenUser="A";const next=client.overlayRescueProgress("A","2026-12-30",{eligible_ids:["c"],completed_ids:[]});assert.deepEqual(next.remaining,["c"]);assert(events.length>=2);
});
test("component wiring: selection journal, guarded finalize, abandon/lookup and shared badge",()=>{
 const quiz=readFileSync(new URL("../src/components/WeakWordsQuiz.tsx",import.meta.url),"utf8"),nav=readFileSync(new URL("../src/components/BottomNav.tsx",import.meta.url),"utf8");
 assert(quiz.includes("activeRound.answered.push"));assert(quiz.includes("persistRound(true)"));assert(quiz.includes("const pagehide=()=>{persistRound(false)}"));
 assert(quiz.includes("if(answerPending||!round.current||!live())return"));assert(quiz.includes("round.current.answered.length!==quizCards.length||results.length!==quizCards.length"));
 assert(quiz.includes("const remaining=new Set(progress.remaining)"));assert(quiz.includes("if(live())setStarting(false)"));assert(nav.includes("const count=progress.remaining.length"));assert(quiz.includes("openLookup(row.japanese,row.reading,e)"));assert(!quiz.includes("flashkado-confusion-"));
});