import test from "node:test";import assert from "node:assert/strict";
import {studyGoalDay,studyGoalBounds,studyGoalProgress,canonicalStudyEventId,rememberStudyGoalIds,readStudyGoalIds} from "../src/lib/dailyStudyGoal.ts";
test("Singapore boundaries, deduplicated cross-device six plus four passes, wrong and old excluded",()=>{
 const day="2026-12-29",bounds=studyGoalBounds(day);assert.equal(bounds.start,"2026-12-28T16:00:00.000Z");assert.equal(bounds.end,"2026-12-29T16:00:00.000Z");
 assert.equal(studyGoalDay(Date.parse(bounds.end)), "2026-12-30");
 assert.equal(canonicalStudyEventId({id:234,client_event_id:"evt0"}),"evt0");
 assert.equal(canonicalStudyEventId({id:234,client_event_id:null}),"legacy:234");
 const six=Array.from({length:6},(_,i)=>"evt"+i),queued=[...Array.from({length:4},(_,i)=>({id:"evt"+(i+6),passed:true,reviewedAt:bounds.start})),{id:"evt0",passed:true,reviewedAt:bounds.start},{id:"fail",passed:false,reviewedAt:bounds.start},{id:"next",passed:true,reviewedAt:bounds.end}];
 assert.deepEqual(studyGoalProgress(day,six,queued),{count:10,confirmed:6,pending:true});
 assert.deepEqual(studyGoalProgress(day,[...six,...queued.slice(0,4).map(x=>x.id)],queued),{count:10,confirmed:10,pending:false});
 assert.equal(studyGoalProgress(day,six,queued.slice(4)).count,6);
});
test("account-separated cache and late prior-day ACK cannot evict current",()=>{
 const m=new Map;globalThis.localStorage={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};
 const day=studyGoalDay(),yesterday=studyGoalDay(Date.now()-86400000);
 rememberStudyGoalIds("a",day,["1","1","2"]);rememberStudyGoalIds("b",day,["3"]);rememberStudyGoalIds("a",yesterday,["old"]);
 assert.deepEqual(readStudyGoalIds("a",day),["1","2"]);assert.deepEqual(readStudyGoalIds("b",day),["3"]);assert.deepEqual(readStudyGoalIds("a",yesterday),[]);
});
