import test from "node:test";import assert from "node:assert/strict";
import {blankDay,blankSettings,queueRoutineDay,queueRoutineSettings,observeRoutineDay,observeRoutineSettings,strictRoutineUnion,assertRoutineWireDay,assertRoutineDayRecord} from "../src/lib/routineSyncModel.ts";
import {createRoutineSyncCoordinator} from "../src/lib/routineSyncCoordinator.ts";
import {routineDay,routineTotals} from "../src/lib/routineActiveTime.ts";
const base=Date.parse("2026-12-29T02:00:00Z"),day=routineDay(base),plan={vocabulary:5,grammar:5,reading:5,listening:5,speaking:5};
const session=(id,skill,start,end)=>({id:"00000000-0000-4000-8000-"+(id==="a"?"000000000001":"000000000002"),skill,started:base+start,intervals:[{start:base+start,end:base+end}]});
const a=session("a","vocabulary",0,240000),b=session("b","reading",180000,360000);
function harness(){
 let now=base+360000,online=true,live=true,settings=blankSettings("a"),remoteSettings=null,remote=null,reads=0,writes=0,settingsWrites=0;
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

test("wire safety rejects non-UUID, invalid day, overlaps, future and overlong session spans",()=>{
 const now=base+360000;
 assert.doesNotThrow(()=>assertRoutineWireDay(day,[a,b],now));
 assert.throws(()=>assertRoutineWireDay(day,[{...a,id:"legacy"}],now));
 assert.throws(()=>assertRoutineWireDay("2026-02-30",[a],now));
 assert.throws(()=>assertRoutineWireDay(day,[a,a],now));
 assert.throws(()=>assertRoutineWireDay(day,[{...a,intervals:[{start:base,end:base+2000},{start:base+1000,end:base+3000}]}],now));
 assert.throws(()=>assertRoutineWireDay(day,[{...a,started:base-905000,intervals:[{start:base,end:base+1000}]}],now));
 assert.throws(()=>assertRoutineWireDay(day,[{...a,intervals:[{start:base,end:now+5001}]}],now));
 assert.throws(()=>assertRoutineDayRecord("a",day,{...blankDay("b",day),pending:[a]},now));
 assert.throws(()=>assertRoutineDayRecord("a",day,{...blankDay("a",day),pending:[a],confirmed:{revision:1,sessions:[{...a,skill:"speaking"}]}},now));
});
test("malformed oldest day retained; conflicted date does not starve newer dates or settings; rotate bounded attempts",async()=>{
 const now=base+360000,old1="2026-12-25",old2="2026-12-26",old3="2026-12-27",old4="2026-12-28";
 const mk=(d,id)=>({id:"00000000-0000-4000-8000-"+String(id).padStart(12,"0"),started:Date.parse(d+"T01:00:00+08:00"),skill:"reading",intervals:[{start:Date.parse(d+"T01:00:00+08:00"),end:Date.parse(d+"T01:01:00+08:00")}]});
 const bad={...blankDay("a",old1),pending:[{...mk(old1,11),id:"bad"}],checkedAt:now};
 const d2={...blankDay("a",old2),pending:[mk(old2,12)],checkedAt:now};
 const d3={...blankDay("a",old3),pending:[mk(old3,13)],checkedAt:now};
 const d4={...blankDay("a",old4),pending:[mk(old4,14)],checkedAt:now};
 const days=new Map([[old1,bad],[old2,d2],[old3,d3],[old4,d4]]);
 let settings={...blankSettings("a"),checkedAt:now,legacyChecked:true,pending:{id:"s",baseRevision:null,minutes:plan}},writes=[],settingsWrites=0,issues=[],status="";
 const local={day:async(d,fn)=>{const next=fn(days.get(d)??blankDay("a",d));days.set(d,next);return next},days:async()=>[...days.values()],settings:async fn=>{settings=fn(settings);return settings}};
 const api={readDay:async()=>null,writeDay:async(d,_r,s)=>{writes.push(d);if(d===old2||d===old3)throw Error("conflict");return {revision:1,sessions:s}},readSettings:async()=>null,writeSettings:async(_e,m)=>{settingsWrites++;return {revision:1,minutes:m}}};
 const c=createRoutineSyncCoordinator({account:"a",api,local,now:()=>now,id:()=>"settings2",online:()=>true,isCurrent:()=>true,onDay(){},onSettings(){},onDayIssue:(d,r)=>issues.push({d,r}),onStatus:s=>status=s});
 await c.refresh(true,false);assert.deepEqual(writes,[old2,old3]);assert.equal(settingsWrites,1);assert.equal(settings.pending,null);assert.equal(status,"error");assert.equal(days.get(old1),bad);
 await c.refresh(true,false);assert.equal(writes[2],old4);assert.equal(days.get(old4).pending.length,0);assert.equal(days.get(old2).pending.length,1);assert.equal(issues.filter(i=>i.d===old1).length,1);assert(!writes.includes(old1));
});
test("malformed today does not prevent valid yesterday and settings",async()=>{
 const h=harness(),now=base+360000,yesterday="2026-12-28";
 const valid={...a,started:base-86400000,intervals:[{start:base-86400000,end:base-86400000+1000}]};
 const bad={...blankDay("a",day),pending:[{...a,id:"wrong"}],checkedAt:now};
 h.days.set(day,bad);h.days.set(yesterday,{...blankDay("a",yesterday),pending:[valid],checkedAt:now});
 await h.coordinator.saveSettings(plan);await h.coordinator.refresh(true,false);
 assert.equal(h.days.get(day),bad);assert.equal(h.days.get(yesterday).pending.length,0);assert.equal(h.counts().settingsWrites,1);
});
