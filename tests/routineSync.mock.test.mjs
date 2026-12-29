import test from "node:test";import assert from "node:assert/strict";
import {blankDay,blankSettings,queueRoutineDay,queueRoutineSettings,observeRoutineDay,observeRoutineSettings,strictRoutineUnion} from "../src/lib/routineSyncModel.ts";
import {createRoutineSyncCoordinator} from "../src/lib/routineSyncCoordinator.ts";
import {routineDay,routineTotals} from "../src/lib/routineActiveTime.ts";
const base=Date.parse("2026-12-29T02:00:00Z"),day=routineDay(base),plan={vocabulary:5,grammar:5,reading:5,listening:5,speaking:5};
const session=(id,skill,start,end)=>({id,skill,started:base+start,intervals:[{start:base+start,end:base+end}]});
const a=session("a","vocabulary",0,240000),b=session("b","reading",180000,360000);
function harness(){
 let now=base,online=true,live=true,settings=blankSettings("a"),remoteSettings=null,remote=null,reads=0,writes=0,settingsWrites=0;
 const days=new Map();
 const local={day:async(d,fn)=>{const next=fn(days.get(d)??blankDay("a",d));days.set(d,next);return next;},days:async()=>[...days.values()],settings:async fn=>{settings=fn(settings);return settings;}};
 const api={readDay:async()=>{reads++;return remote;},writeDay:async(_d,expected,sessions)=>{writes++;if((remote?.revision??null)!==expected)return null;remote={revision:(expected??0)+1,sessions};return remote;},readSettings:async()=>remoteSettings,writeSettings:async(expected,minutes)=>{settingsWrites++;if((remoteSettings?.revision??null)!==expected)return null;remoteSettings={revision:(expected??0)+1,minutes};return remoteSettings;}};
 let id=0;const coordinator=createRoutineSyncCoordinator({account:"a",local,api,online:()=>online,isCurrent:()=>live,now:()=>now,id:()=>String(++id),onDay(){},onSettings(){},onStatus(){}});
 return {coordinator,days,local,api,now:n=>{now+=n},offline:()=>{online=false},online:()=>{online=true},revoke:()=>{live=false},remote:v=>{remote=v},remoteSettings:v=>{remoteSettings=v},counts:()=>({reads,writes,settingsWrites}),state:()=>settings,cloud:()=>remote};
}
test("dirty batch, no per-tap or idle write, offline retained, overlap union across device CAS conflict",async()=>{
 const h=harness(),c=h.coordinator;h.offline();await c.queue(day,a);await c.refresh(false,true);assert.equal(h.counts().writes,0);
 h.online();await c.refresh(true,true);assert.equal(h.counts().writes,1);assert.equal(h.days.get(day).pending.length,0);
 await c.queue(day,a);await c.refresh(false,false);assert.equal(h.counts().writes,1);
 h.remote({revision:2,sessions:[a,b]});const extension={...a,intervals:[{start:base,end:base+300000}]};await c.queue(day,extension);
 await c.refresh(false,false);assert.equal(h.counts().writes,1);h.now(60000);await c.refresh(false,false);
 assert.equal(h.counts().writes,3);assert.equal(h.cloud().revision,3);assert.equal(h.days.get(day).pending.length,0);
 assert.equal(routineTotals(h.cloud().sessions,day).vocabulary,300000);assert.equal(routineTotals(h.cloud().sessions,day).reading,60000);
});
test("late ACK never loses newer same-session intervals; identity mismatch rejected",()=>{
 let row=queueRoutineDay(blankDay("a",day),a);
 const extension={...a,intervals:[{start:base,end:base+300000}]};row=queueRoutineDay(row,extension);
 row=observeRoutineDay(row,{revision:1,sessions:[a]},base);
 assert.equal(row.pending[0].intervals[0].end,base+300000);
 assert.throws(()=>strictRoutineUnion(day,[a],[{...a,skill:"speaking"}]));
});
test("existing cloud plan and legacy local conflict requires explicit choice; no silent overwrite",async()=>{
 const h=harness(),c=h.coordinator;h.remoteSettings({revision:4,minutes:{...plan,reading:8}});
 await c.refresh(false,true,plan);assert.equal(h.state().conflict,true);assert.equal(h.counts().settingsWrites,0);
 await c.resolveSettings("local");h.now(60000);await c.refresh(false,false);assert.equal(h.counts().settingsWrites,1);assert.equal(h.state().confirmed.minutes.reading,5);
 assert.equal(h.state().pending,null);h.revoke();await c.refresh(true,true);assert.equal(h.counts().settingsWrites,1);
});

 test("delayed Save8 then explicit Save5 survives old CAS ACK and next refresh",async()=>{
 const h=harness(),c=h.coordinator;h.remoteSettings({revision:1,minutes:plan});await c.refresh(true,true);
 await c.saveSettings({...plan,reading:8});
 const write=h.api.writeSettings;let release,started;const gate=new Promise(r=>release=r),begin=new Promise(r=>started=r);
 h.api.writeSettings=async(expected,minutes)=>{started();await gate;return write(expected,minutes);};
 const old=c.refresh(true,false);await begin;await c.saveSettings(plan);
 assert.equal(h.state().pending.minutes.reading,5);
 await h.local.settings(r=>observeRoutineSettings(r,{revision:1,minutes:plan},base));
 assert.equal(h.state().pending.minutes.reading,5,"base read does not erase revert");
 release();await old;assert.equal(h.state().confirmed.minutes.reading,8);assert.equal(h.state().pending.minutes.reading,5);
 assert.equal(h.state().pending.baseRevision,2);assert.equal(h.state().conflict,false);
 h.api.writeSettings=write;await c.refresh(true,false);assert.equal(h.state().confirmed.minutes.reading,5);
 assert.equal(h.state().confirmed.revision,3);assert.equal(h.state().pending,null);assert.equal(h.counts().settingsWrites,2);
 });
