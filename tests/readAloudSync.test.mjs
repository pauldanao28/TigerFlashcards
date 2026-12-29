import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {emptySyncState,passageId,parseSyncState,observe,replaySyncIntents,applyIntent,syncBytes} from "../src/lib/readAloudSyncState.ts";
import {flushReadAloudIntents} from "../src/lib/readAloudSyncTransport.ts";
import {appendIntent,acknowledgeOutbox,replaceBlockedIntent} from "../src/lib/readAloudSyncOutbox.ts";
import {createReadAloudCoordinator,SYNC_DELAY,SYNC_MAX_DELAY} from "../src/lib/readAloudSyncCoordinator.ts";
import {legacyToSyncState} from "../src/lib/readAloudSyncLegacy.ts";
import {reviewAction,conflictPassage} from "../src/lib/readAloudSyncReview.ts";
const token=n=>"12345678-1234-1234-1234-"+String(n).padStart(12,"0");
const deviceA=token(1),deviceB=token(2);
const op=(device,seq,intent)=>({device,seq,intent});
const sample=async(n=1,completed=0,target=5)=>{const p={epoch:token(n+10),level:"N3",minutes:5,target,completed,understood:true,label:"Reading "+n,passage:{text:"文章"+n,meaning:"Meaning "+n,vocabulary:[{word:"文章",reading:"ぶんしょう",meaning:"sentence"}],questions:[{question:"Question",answer:"Answer"}]}};return [await passageId(p.passage),p]};
const fresh=async()=>{const s=emptySyncState(),[id,p]=await sample();s.active=id;s.passages[id]=p;s.shelf=[id];return {s,id,p}};
test("same-epoch two-device repetitions apply exactly once and cap the target",async()=>{
  const {s,id,p}=await fresh(),r={kind:"repeat",id,epoch:p.epoch};
  let out=replaySyncIntents(s,[op(deviceA,1,r),op(deviceB,1,r),op(deviceA,1,r)]);
  assert.equal(out.state.passages[id].completed,2);assert.equal(out.accepted,3);
  out=replaySyncIntents(out.state,[op(deviceA,2,r),op(deviceA,3,r),op(deviceA,4,r),op(deviceA,5,r)]);
  assert.equal(out.state.passages[id].completed,5);assert.equal(out.state.ackThrough[deviceA],5);
});
test("target conflict, stale confirmation and restart epoch protect latest progress",async()=>{
  const {s,id,p}=await fresh(),obs=observe(s);
  let out=replaySyncIntents(s,[op(deviceA,1,{kind:"repeat",id,epoch:p.epoch}),op(deviceA,2,{kind:"target",id,epoch:p.epoch,target:1})]);
  assert.equal(out.state.passages[id].completed,1);assert.ok(applyIntent(out.state,{kind:"stop",expected:obs}).conflict);
  assert.ok(applyIntent(out.state,{kind:"target",id,epoch:p.epoch,target:0}).conflict);
  const reset=applyIntent(out.state,{kind:"restart",observed:observe(out.state),nextEpoch:token(99)});
  assert.equal(reset.state.passages[id].completed,0);
  assert.ok(applyIntent(reset.state,{kind:"repeat",id,epoch:p.epoch}).conflict);
});
test("explicit removal rotates retained active epoch, stale save/repeat cannot resurrect, deliberate re-add requires observed tombstone",async()=>{
 const {s,id,p}=await fresh();
 const removed=applyIntent(s,{kind:"remove",observed:observe(s),nextEpoch:token(90),tombstone:token(91)});
 assert.equal(removed.state.shelf.length,0);assert.equal(removed.state.active,id);
 assert.ok(applyIntent(removed.state,{kind:"repeat",id,epoch:p.epoch}).conflict);
 const save={kind:"save",id,epoch:token(90),label:"Saved",observedTombstone:null};
 assert.ok(applyIntent(removed.state,save).conflict);
 assert.deepEqual(applyIntent(removed.state,{...save,observedTombstone:token(91)}).state.shelf,[id]);
});
test("five saved cap and different active local draft remain unresolved without eviction",async()=>{
 const {s}=await fresh();
 for(let n=2;n<=5;n++){const [id,p]=await sample(n);s.shelf.push(id);s.passages[id]=p;}
 const [id,p]=await sample(6);const next=applyIntent(s,{kind:"new",expected:observe(s),id,practice:p});
 assert.equal(next.state.shelf.length,5);
 assert.ok(applyIntent(next.state,{kind:"save",id,epoch:p.epoch,label:p.label,observedTombstone:null}).conflict);
 const legacy=emptySyncState();legacy.active=id;legacy.passages[id]=p;
 assert.ok(applyIntent(s,{kind:"import",state:legacy}).conflict);
 assert.equal(s.shelf.length,5);
});
test("overlapping legacy target/count/epoch requires per-passage explicit review, never max-merges",async()=>{
 const {s,id,p}=await fresh(),legacy=structuredClone(s);s.passages[id].completed=0;s.passages[id].target=5;s.passages[id].epoch=token(91);
 legacy.passages[id].completed=4;legacy.passages[id].target=8;
 const pending=op(deviceA,1,{kind:"import",state:legacy});
 assert.ok(applyIntent(s,pending.intent,7).conflict);
 assert.equal(reviewAction(s,pending,[],"cloud",{},7),null);
 const keepCloud=reviewAction(s,pending,[],"cloud",{[id]:"cloud"},7);
 const useLocal=reviewAction(s,pending,[],"local",{[id]:"local"},7);
 assert.equal(applyIntent(s,keepCloud,7).state.passages[id].completed,0);
 assert.equal(applyIntent(s,keepCloud,7).state.passages[id].target,5);
 assert.equal(applyIntent(s,keepCloud,7).state.passages[id].epoch,token(91));
 assert.equal(applyIntent(s,useLocal,7).state.passages[id].completed,4);
 assert.equal(applyIntent(s,useLocal,7).state.passages[id].target,8);
 assert.equal(applyIntent(s,useLocal,7).state.passages[id].epoch,legacy.passages[id].epoch);
 assert.ok(applyIntent(s,useLocal,8).conflict);
 const changed=structuredClone(s);changed.passages[id].completed=1;
 assert.ok(applyIntent(changed,useLocal,7).conflict);
});
test("cloud validation validates content hash and payload shape; max-duration six passage fixture is within bound",async()=>{
 const s=emptySyncState();
 for(let n=1;n<=6;n++){const [,p]=await sample(n);p.passage.text=("文章"+n).repeat(2000);p.passage.meaning=("Example meaning "+n+" ").repeat(300).trim();const id=await passageId(p.passage);s.passages[id]=p;n===6?s.active=id:s.shelf.push(id);}
 assert.ok(syncBytes(s)<262144);assert.deepEqual(await parseSyncState(s),s);
 const malformed=structuredClone(s);malformed.passages[s.active].passage.text="changed";assert.equal(await parseSyncState(malformed),null);
 assert.equal(await parseSyncState({...s,version:2}),null);
 const oversized=structuredClone(s);oversized.passages[s.active].passage.text="余".repeat(100000);assert.equal(await parseSyncState(oversized),null);
});
test("CAS stale revision reload then reapply, lost response watermark deduplicates",async()=>{
 const {s,id,p}=await fresh(),repeat={kind:"repeat",id,epoch:p.epoch};
 let remote={revision:2,state:replaySyncIntents(s,[op(deviceB,1,repeat)]).state},reads=0,writes=0;
 const api={read:async()=>{reads++;return {...remote,schema_version:1}},insert:async()=>null,update:async(rev,state)=>{writes++;if(rev!==remote.revision)return null;remote={revision:rev+1,state};return remote.revision}};
 const result=await flushReadAloudIntents(api,{revision:1,state:s},[op(deviceA,1,repeat)],()=>true);
 assert.equal(reads,1);assert.equal(writes,2);assert.equal(result.row.state.passages[id].completed,2);
 const retry=await flushReadAloudIntents(api,undefined,[op(deviceA,1,repeat)],()=>true);
 assert.equal(retry.accepted,1);assert.equal(writes,2);
});
test("concurrent first insert and auth revocation retain unacknowledged work",async()=>{
 const {s}=await fresh(),intent={kind:"import",state:s};let remote=null,current=true,writes=0;
 const api={read:async()=>remote&&({...remote,schema_version:1}),insert:async(state)=>{writes++;remote={revision:1,state};current=false;return 1},update:async()=>{throw Error("unexpected")}};
 await assert.rejects(flushReadAloudIntents(api,null,[op(deviceA,1,intent)],()=>current),{name:"AbortError"});
 current=true;
 const retry=await flushReadAloudIntents(api,undefined,[op(deviceA,1,intent)],()=>current);assert.equal(retry.accepted,1);assert.equal(writes,1);
});
test("outbox acknowledges only exact device watermark, leaves later local intents, monotonic confirmed revision",async()=>{
 const {s,id,p}=await fresh(),r={kind:"repeat",id,epoch:p.epoch};
 let local={userId:"account",device:deviceA,nextSeq:1,confirmed:{revision:1,state:s},pending:[],legacyQueued:false,legacyAcknowledged:false};
 local=appendIntent(appendIntent(local,r),r);
 const row={revision:2,state:replaySyncIntents(s,[local.pending[0]]).state};
 local=acknowledgeOutbox(local,row);assert.equal(local.pending.length,1);assert.equal(local.pending[0].seq,2);
 assert.equal(acknowledgeOutbox(local,{revision:1,state:s}).confirmed.revision,2);
});
test("malformed remote and unresolved conflict never write over cloud",async()=>{
 const {s,id,p}=await fresh(),r={kind:"repeat",id,epoch:p.epoch};let writes=0;
 const api={read:async()=>({schema_version:2,revision:1,state:s}),insert:async()=>{writes++;return 1},update:async()=>{writes++;return 2}};
 await assert.rejects(flushReadAloudIntents(api,undefined,[op(deviceA,1,r)],()=>true),/Malformed cloud/);
 const result=await flushReadAloudIntents(api,{revision:1,state:s},[op(deviceA,2,r)],()=>true);
 assert.ok(result.conflict);assert.equal(result.accepted,0);assert.equal(writes,0);
});

test("legacy import retains exact passage, progress and source keys; malformed legacy is not reset",async()=>{
 const {s,id,p}=await fresh();
 const {epoch,label,...fields}=p;fields.completed=2;
 const activeRaw=JSON.stringify({version:1,...fields}),shelfRaw=JSON.stringify({version:1,entries:[{session:{version:1,...fields},label,lastPracticed:3}]});
 const legacy=await legacyToSyncState({activeRaw,shelfRaw});
 assert.equal(legacy.active,id);assert.equal(legacy.passages[id].completed,2);
 await assert.rejects(legacyToSyncState({activeRaw:"broken",shelfRaw}),/unreadable/);
});
test("coordinator batches 100 local taps without per-tap reads/writes, max delay and fresh reopen TTL",async()=>{
 const {s,id,p}=await fresh();let now=1000,reads=0,writes=0,tasks=new Map(),nextTimer=0;
 let local={userId:"account",device:deviceA,nextSeq:1,confirmed:undefined,pending:[],legacyQueued:false,legacyAcknowledged:false};
 let remote={revision:1,state:s},latest;
 const api={read:async()=>{reads++;return {...remote,schema_version:1}},insert:async()=>{throw Error("unexpected")},update:async(rev,state)=>{writes++;remote={revision:rev+1,state};return rev+1}};
 const c={userId:"account",api,local:async fn=>{local=fn(local);return local},isCurrent:()=>true,online:()=>true,onState:(state,status)=>latest={state,status},now:()=>now,setTimer:(cb,ms)=>{tasks.set(++nextTimer,{cb,due:now+ms});return nextTimer},clearTimer:id=>tasks.delete(id)};
 const sync=createReadAloudCoordinator(c);
 await sync.initialize({activeRaw:null,shelfRaw:null},emptySyncState());assert.equal(reads,1);assert.equal(writes,0);
 for(let i=0;i<100;i++){now+=150;await sync.mutate({kind:"repeat",id,epoch:p.epoch});}
 assert.equal(writes,0);assert.equal(reads,1);assert.equal(latest.state.passages[id].completed,5);assert.equal(tasks.size,1);
 const due=[...tasks.values()][0].due;assert.ok(due<=1000+150+SYNC_MAX_DELAY);assert.ok(due<=now+SYNC_DELAY);
 await sync.refresh(true);assert.equal(writes,1);assert.equal(reads,1);assert.equal(local.pending.length,0);
 sync.close();const reopened=createReadAloudCoordinator(c);await reopened.refresh();assert.equal(reads,1);reopened.close();
});

test("pending save retains exact stale unsaved draft without replacing newer active; tombstone prevents stale resurrection",async()=>{
 const {s,id,p}=await fresh();s.shelf=[];const [nextId,next]=await sample(2);const remote=applyIntent(s,{kind:"new",expected:observe(s),id:nextId,practice:next}).state;
 assert.equal(remote.passages[id],undefined);
 const save={kind:"save",id,epoch:p.epoch,practice:p,label:p.label,observedTombstone:null};
 const merged=applyIntent(remote,save);assert.equal(merged.conflict,null);assert.equal(merged.state.active,nextId);assert.deepEqual(merged.state.passages[id],p);
 remote.tombstones[id]=token(93);assert.ok(applyIntent(remote,save).conflict);
});
test("full shelf requires explicit exact removal; reviewed save does not evict another entry",async()=>{
 const {s}=await fresh();
 for(let n=2;n<=5;n++){const [id,p]=await sample(n);s.shelf.push(id);s.passages[id]=p;}
 const [id,p]=await sample(6);s.active=id;s.passages[id]=p;
 const pending=op(deviceA,1,{kind:"save",id,epoch:p.epoch,label:p.label,practice:p,observedTombstone:null});
 assert.equal(reviewAction(s,pending,[],"cloud"),null);
 const removed=s.shelf[2],resolution=reviewAction(s,pending,[removed],"cloud");
 assert.ok(resolution);const merged=applyIntent(s,resolution);
 assert.equal(merged.conflict,null);assert.equal(merged.state.shelf.length,5);assert.ok(merged.state.shelf.includes(id));assert.ok(!merged.state.shelf.includes(removed));
 assert.ok(s.shelf.every(old=>old===removed||merged.state.shelf.includes(old)));
 const newer=structuredClone(s);newer.passages[removed].completed=1;
 assert.ok(applyIntent(newer,resolution).conflict);
});
test("different active draft is shown and can be explicitly reapplied or discarded to local review backup",async()=>{
 const {s}=await fresh(),[id,p]=await sample(7);
 const intent={kind:"new",expected:null,id,practice:p},pending=op(deviceA,1,intent);
 assert.equal(conflictPassage(pending).passage.text,p.passage.text);
 assert.ok(applyIntent(s,intent).conflict);
 const resolution=reviewAction(s,pending,[],"local");assert.ok(resolution);
 assert.equal(applyIntent(s,resolution).state.active,id);
 const local={userId:"a",device:deviceA,nextSeq:2,confirmed:{revision:1,state:s},pending:[pending],legacyQueued:true,legacyAcknowledged:true};
 const discarded=replaceBlockedIntent(local,pending,{kind:"discard"});
 assert.equal(discarded.reviewBackups[0].intent.practice.passage.text,p.passage.text);
 assert.equal(replaySyncIntents(s,discarded.pending).state.ackThrough[deviceA],1);
});
test("legacy competing active must be chosen explicitly; unrelated saved data remains",async()=>{
 const {s}=await fresh(),[id,p]=await sample(8),legacy=emptySyncState();
 legacy.active=id;legacy.passages[id]=p;
 const pending=op(deviceA,1,{kind:"import",state:legacy});
 assert.ok(applyIntent(s,pending.intent).conflict);
 const useLocal=reviewAction(s,pending,[],"local"),useCloud=reviewAction(s,pending,[],"cloud");
 assert.equal(applyIntent(s,useLocal).state.active,id);
 assert.equal(applyIntent(s,useCloud).state.active,s.active);
 assert.deepEqual(applyIntent(s,useLocal).state.shelf,s.shelf);
});

test("deep cloud validation rejects unknown passage fields and unknown local intent cannot be acknowledged",async()=>{
 const {s,id}=await fresh();const malformed=structuredClone(s);malformed.passages[id].passage.extra="unknown";
 assert.equal(await parseSyncState(malformed),null);
 const out=replaySyncIntents(s,[op(deviceA,1,{kind:"unknown"})]);assert.equal(out.accepted,0);assert.ok(out.conflict);
});
test("delayed account read and revocation never publishes previous-account state after logout",async()=>{
 const {s}=await fresh();let live=true,resolveRead,reads=0,localWrites=0,published=[];
 let local={userId:"account",device:deviceA,nextSeq:1,confirmed:undefined,pending:[],legacyQueued:true,legacyAcknowledged:true};
 const api={read:()=>{reads++;return new Promise(resolve=>resolveRead=resolve)},insert:async()=>{throw Error("unexpected")},update:async()=>{throw Error("unexpected")}};
 const sync=createReadAloudCoordinator({userId:"account",api,local:async fn=>{const next=fn(local);if(next!==local)localWrites++;local=next;return local},isCurrent:()=>live,online:()=>true,onState:(state,status)=>published.push({state,status})});
 const pending=sync.refresh();await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);
 live=false;const count=published.length;resolveRead({revision:1,schema_version:1,state:s});await pending;
 assert.equal(published.length,count);assert.equal(localWrites,0);assert.equal(local.confirmed,undefined);sync.close();
});


test("durable local cache becomes ready and permits local actions before delayed cloud read settles",async()=>{
 const {s,id,p}=await fresh();let reads=0,writes=0,release,ready=false,last,remote={revision:1,state:s};
 let local={userId:"account",device:deviceA,nextSeq:1,confirmed:remote,pending:[],legacyQueued:true,legacyAcknowledged:true,lastReadAt:0};
 const api={read:()=>{reads++;return new Promise(resolve=>release=()=>resolve({...remote,schema_version:1}))},insert:async()=>{throw Error("unexpected")},update:async(rev,state)=>{writes++;remote={revision:rev+1,state};return rev+1}};
 const sync=createReadAloudCoordinator({userId:"account",api,local:async fn=>{local=fn(local);return local},isCurrent:()=>true,online:()=>true,onState:(state,status)=>{last={state,status,ready}}});
 const opening=sync.initialize({activeRaw:null,shelfRaw:null},emptySyncState(),()=>{ready=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);assert.equal(last.ready,true);assert.equal(last.state.active,id);
 assert.equal(await sync.mutate({kind:"repeat",id,epoch:p.epoch}),true);
 assert.equal(await sync.mutate({kind:"target",id,epoch:p.epoch,target:8}),true);
 assert.equal(last.state.passages[id].completed,1);assert.equal(last.state.passages[id].target,8);assert.equal(writes,0);assert.equal(reads,1);
 release();await opening;assert.equal(last.state.passages[id].completed,1);
 await sync.refresh(true);assert.equal(writes,1);assert.equal(reads,1);assert.equal(remote.state.passages[id].target,8);assert.equal(local.pending.length,0);sync.close();
});
test("local-first legacy actions stay queued through delayed overlapping reset; explicit local choice preserves both",async()=>{
 const {s,id,p}=await fresh(),legacy=structuredClone(s);legacy.passages[id].completed=4;legacy.passages[id].target=8;s.passages[id].completed=0;s.passages[id].epoch=token(99);
 let reads=0,writes=0,release,ready=false,last,remote={revision:3,state:s};
 let local={userId:"account",device:deviceA,nextSeq:1,confirmed:undefined,pending:[],legacyQueued:false,legacyAcknowledged:false};
 const api={read:()=>{reads++;return new Promise(resolve=>release=()=>resolve({...remote,schema_version:1}))},insert:async()=>{throw Error("unexpected")},update:async(rev,state)=>{writes++;remote={revision:rev+1,state};return rev+1}};
 const sync=createReadAloudCoordinator({userId:"account",api,local:async fn=>{local=fn(local);return local},isCurrent:()=>true,online:()=>true,onState:(state,status,conflict,pending,blocked,revision)=>{last={state,status,conflict,pending,blocked,revision,ready}}});
 const opening=sync.initialize({activeRaw:"legacy backup",shelfRaw:null},legacy,()=>{ready=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(last.ready,true);assert.equal(last.state.passages[id].target,8);
 assert.equal(await sync.mutate({kind:"repeat",id,epoch:legacy.passages[id].epoch}),true);assert.equal(last.state.passages[id].completed,5);assert.equal(writes,0);
 release();await opening;assert.equal(last.status,"review");assert.equal(last.state.passages[id].completed,0);assert.equal(last.pending.length,2);
 assert.equal(local.legacyBackup.activeRaw,"legacy backup");assert.equal(last.revision,3);
 const reviewed=reviewAction(last.state,last.blocked,[],"local",{[id]:"local"},last.revision);assert.ok(reviewed);
 await sync.resolve(last.blocked,reviewed);assert.equal(writes,1);assert.equal(remote.state.passages[id].completed,5);assert.equal(remote.state.passages[id].target,8);assert.equal(local.pending.length,0);sync.close();
});
test("keeping cloud reset leaves old-epoch repeat conflict pending; no resurrection",async()=>{
 const {s,id,p}=await fresh(),legacy=structuredClone(s);legacy.passages[id].completed=4;legacy.passages[id].target=8;s.passages[id].epoch=token(98);s.passages[id].completed=0;
 const pending=op(deviceA,1,{kind:"import",state:legacy}),reviewed=reviewAction(s,pending,[],"cloud",{[id]:"cloud"},3);
 const result=replaySyncIntents(s,[{...pending,intent:reviewed},op(deviceA,2,{kind:"repeat",id,epoch:legacy.passages[id].epoch})],3);
 assert.equal(result.accepted,1);assert.ok(result.conflict);assert.equal(result.state.passages[id].completed,0);assert.equal(result.state.passages[id].target,5);
});
test("legacy review is fenced to exact account revision even when CAS loses a race",async()=>{
 const {s,id}=await fresh(),legacy=structuredClone(s);legacy.passages[id].target=8;legacy.passages[id].epoch=token(77);
 const pending=op(deviceA,1,{kind:"import",state:legacy}),reviewed=reviewAction(s,pending,[],"local",{[id]:"local"},5);
 let writes=0,reads=0;const changed=structuredClone(s);changed.passages[id].completed=1;
 const api={read:async()=>{reads++;return {schema_version:1,revision:6,state:changed}},insert:async()=>{throw Error("unexpected")},update:async()=>{writes++;return null}};
 const result=await flushReadAloudIntents(api,{revision:5,state:s},[{...pending,intent:reviewed}],()=>true);
 assert.equal(writes,1);assert.equal(reads,1);assert.equal(result.accepted,0);assert.ok(result.conflict);assert.equal(result.row.state.passages[id].completed,1);
});
test("auth swap during delayed local-first read retains durable local actions but never publishes remote",async()=>{
 const {s,id,p}=await fresh();let live=true,release,ready=false,last,writes=0,publications=0;
 let local={userId:"account",device:deviceA,nextSeq:1,confirmed:{revision:1,state:s},pending:[],legacyQueued:true,legacyAcknowledged:true,lastReadAt:0};
 const api={read:()=>new Promise(resolve=>release=()=>resolve({schema_version:1,revision:2,state:s})),insert:async()=>{writes++;return 1},update:async()=>{writes++;return 2}};
 const sync=createReadAloudCoordinator({userId:"account",api,local:async fn=>{local=fn(local);return local},isCurrent:()=>live,online:()=>true,onState:(state)=>{last=state;publications++;}});
 const opening=sync.initialize({activeRaw:null,shelfRaw:null},emptySyncState(),()=>{ready=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(ready,true);
 await sync.mutate({kind:"repeat",id,epoch:p.epoch});assert.equal(last.passages[id].completed,1);
 live=false;const before=publications;release();await opening;
 assert.equal(publications,before);assert.equal(local.pending.length,1);assert.equal(local.confirmed.revision,1);assert.equal(writes,0);sync.close();
});
test("actual Read Aloud entry wiring keeps explicit generation, auth revocation, account-local writes and batched sync",()=>{
 const ui=readFileSync(new URL("../src/components/ReadingAloudDrill.tsx",import.meta.url),"utf8");
 const hook=readFileSync(new URL("../src/lib/useReadAloudSync.ts",import.meta.url),"utf8");
 const coordinator=readFileSync(new URL("../src/lib/readAloudSyncCoordinator.ts",import.meta.url),"utf8");
 assert.equal((ui.match(/authedFetch\("\/api\/reader\/generate"/g)||[]).length,1);
 assert.ok(ui.includes('onClick={generate}'));assert.ok(ui.includes('mutate({kind:"repeat",id:p.id,epoch:p.epoch})'));
 assert.ok(ui.includes('mutate({kind:"new",expected:null,id,practice},true,true)'));
 assert.ok(ui.includes('resolveConflict'));assert.ok(ui.includes('setGeneratedRecovery'));
 assert.doesNotMatch(ui,/mutateReadAloudStorage|localStorage\.setItem/);
 assert.ok(hook.includes('supabase.auth.onAuthStateChange(accountEvent)'));assert.ok(hook.includes('event==="SIGNED_OUT"'));
 assert.ok(hook.includes('revoked.abort()'));assert.ok(hook.includes('mutateOutbox(userId'));
 assert.ok(hook.includes('stored.legacyQueued?emptySyncState():await legacyToSyncState(backup)'));
 assert.ok(hook.includes('if(live()&&(current.confirmed!==undefined||current.pending.length>0))booted=true'));
 assert.ok(coordinator.includes('guard();onLocalReady?.(current);publish(current)'));
 assert.ok(ui.includes('legacyOverlapIds(view.state,conflictIntent.state)'));
 assert.ok(ui.includes('overlapIds.some(id=>!overlapChoices[id])'));
 assert.ok(coordinator.includes('SYNC_READ_TTL=180_000, SYNC_DELAY=30_000, SYNC_MAX_DELAY=60_000'));
 assert.ok(coordinator.includes('if(accepted)arm()'));
});
