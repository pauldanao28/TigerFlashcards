import test from "node:test";
import assert from "node:assert/strict";
import {routineDay,routineTotals,sampleRoutine,startRoutine,splitRoutineInterval,mergeRoutineSessions} from "../src/lib/routineActiveTime.ts";
import {createRoutineTracker} from "../src/lib/routineTracker.ts";
const wall=Date.parse("2026-12-29T02:00:00Z"),day=routineDay(wall);
function harness(shared=new Map()){
  let mono=0,visible=true,failed=false,writes=0,id=0;
  const prefix=Math.random().toString(36).slice(2);
  const tracker=createRoutineTracker({clock:()=>({mono,wall:wall+mono}),foreground:()=>visible,storage:()=>({get length(){return shared.size},key:i=>[...shared.keys()][i]??null,getItem:k=>shared.get(k)??null,setItem:(k,v)=>{if(failed)throw Error("denied");writes++;shared.set(k,v);}}),id:()=>prefix+ ++id});
  const advance=n=>{for(let i=0;i<n;i++){mono+=1000;tracker.tick();}};
  const gap=n=>{mono+=n;tracker.tick();};
  const register=(token,skill,mode="interactive",account="a")=>tracker.register({account,token,skill,mode});
  return {tracker,advance,gap,register,shared,writes:()=>writes,hide:()=>{visible=false;tracker.pause()},show:()=>{visible=true;tracker.refresh()},fail:v=>failed=v};
}
test("Singapore midnight split, deterministic cross-device and cross-skill union, duplicate retry",()=>{
  const x=Date.parse("2026-12-29T15:59:59Z"),split=splitRoutineInterval({start:x,end:x+3000});
  assert.deepEqual(split.map(p=>p.day),["2026-12-29","2026-12-30"]);
  const mk=(id,skill,start,end)=>({id,skill,started:wall+start,intervals:[{start:wall+start,end:wall+end}]});
  const a=mk("a","vocabulary",0,240000),b=mk("b","vocabulary",180000,360000),c=mk("c","speaking",300000,420000);
  const totals=routineTotals([c,b,a,a],day);
  assert.equal(totals.vocabulary,360000);assert.equal(totals.speaking,60000);
  assert.deepEqual(totals,routineTotals([a,b,c],day));
  assert.equal(mergeRoutineSessions([a],[a]).length,1);
});
test("no Home/menu minutes; eligible event only, 30s local batches, idle expiry and explicit pause",()=>{
  const h=harness(),t=h.tracker;t.setAccount("a");h.advance(20);assert.equal(t.getSnapshot().totals.vocabulary,0);
  const unregister=h.register("study","vocabulary");h.advance(10);assert.equal(t.getSnapshot().totals.vocabulary,0);
  t.touch("study","a");h.advance(29);assert.equal(h.writes(),0);h.advance(1);assert.equal(h.writes(),1);
  h.advance(30);assert.equal(t.getSnapshot().totals.vocabulary,60000);assert.equal(t.getSnapshot().active,null);
  t.touch("study","a");h.advance(2);t.manualStop();t.touch("study","a");h.advance(10);assert.equal(t.getSnapshot().totals.vocabulary,62000);
  t.start();h.advance(2);unregister();h.advance(10);assert.equal(t.getSnapshot().totals.vocabulary,64000);
});
test("long Reading requires explicit start; hidden, loading route removal, sleep gaps and long checkpoint",()=>{
  const h=harness(),t=h.tracker;t.setAccount("a");const remove=h.register("reader","reading","long");
  t.touch("reader","a");h.advance(10);assert.equal(t.getSnapshot().totals.reading,0);
  t.start();h.advance(3);h.hide();h.gap(180000);h.show();h.advance(2);assert.equal(t.getSnapshot().totals.reading,3000);
  t.start();h.advance(2);h.gap(10000);assert.equal(t.getSnapshot().totals.reading,5000);assert.equal(t.getSnapshot().active,null);
  t.start();h.advance(900);assert.equal(t.getSnapshot().totals.reading,905000);assert.equal(t.getSnapshot().active,null);
  remove();assert.equal(t.getSnapshot().eligible,null);
});
test("one active skill, stale callbacks and other account never add time; failure retained for original account",()=>{
  const h=harness(),t=h.tracker;t.setAccount("a");h.register("study","vocabulary");t.touch("study","a");h.advance(4);
  h.register("reading","reading","long");t.touch("study","a");h.advance(2);assert.equal(t.getSnapshot().totals.vocabulary,4000);
  t.start();h.advance(3);h.fail(true);t.pause();assert.equal(t.getSnapshot().storageError,true);
  t.setAccount("b");h.register("other","grammar","interactive","b");t.touch("study","a");h.advance(4);assert.equal(t.getSnapshot().totals.grammar,0);
  t.setAccount("a");assert.equal(t.getSnapshot().totals.reading,3000);h.fail(false);t.checkpoint();assert.equal(t.pendingCount(),0);
  t.setAccount("b");assert.equal(t.getSnapshot().totals.reading,0);
});
test("same-account tabs overlapping intervals are deduped and preserve distinct journal rows",()=>{
  const store=new Map(),a=harness(store),b=harness(store);
  for(const h of [a,b]){h.tracker.setAccount("a");h.register("study","vocabulary");h.tracker.touch("study","a");h.advance(10);h.tracker.pause();}
  a.tracker.refresh();b.tracker.refresh();assert.equal(store.size,2);assert.equal(a.tracker.getSnapshot().totals.vocabulary,10000);assert.equal(b.tracker.getSnapshot().totals.vocabulary,10000);
  const reopened=harness(store);reopened.tracker.setAccount("a");assert.equal(reopened.tracker.getSnapshot().totals.vocabulary,10000);assert.equal(reopened.tracker.getSnapshot().active,null);
});
test("unreliable elapsed and forward clock jump never create intervals",()=>{
  const run=startRoutine("study","vocabulary","interactive",{mono:0,wall},"id");
  assert.equal(sampleRoutine(run,{mono:1000,wall:wall+60000},true).active,null);
  assert.equal(sampleRoutine(run,{mono:10000,wall:wall+10000},true).interval,undefined);
  assert.equal(sampleRoutine(run,{mono:1000,wall:wall+1000},false).interval,undefined);
});

test("playback focus resume only for current actual media, manual pause persists across claim change, cap requires explicit resume",()=>{
  const h=harness(),t=h.tracker;t.setAccount("a");
  let release=t.register({account:"a",token:"listening",skill:"listening",mode:"playback",autoPlayback:true});
  t.start("listening",true);h.advance(3);h.hide();h.gap(10000);h.show();t.resumePlayback();h.advance(2);
  assert.equal(t.getSnapshot().totals.listening,5000);
  t.manualStop();release();release=t.register({account:"a",token:"listening",skill:"listening",mode:"interactive"});
  t.touch("listening","a");h.advance(5);assert.equal(t.getSnapshot().totals.listening,5000);
  release();release=t.register({account:"a",token:"listening",skill:"listening",mode:"playback",autoPlayback:true});t.resumePlayback();h.advance(2);assert.equal(t.getSnapshot().totals.listening,5000);
  t.start("listening");h.advance(900);assert.equal(t.getSnapshot().active,null);t.resumePlayback();h.advance(4);assert.equal(t.getSnapshot().totals.listening,905000);
  t.start("listening");h.advance(1);assert.equal(t.getSnapshot().totals.listening,906000);release();
});
