import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const read = p => fs.readFileSync(new URL("../"+p, import.meta.url), "utf8");
const study = read("src/components/StudyView.tsx");
const start = study.indexOf("  const updateStreak = async () => {");
const end = study.indexOf("  const incrementStudyCount = async () => {", start);
assert.ok(start >= 0 && end > start);
const code = ts.transpileModule(study.slice(start,end), {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(opts={}){
 let day="2026-12-31", account="A", calls=0, saves=[], dirty=0;
 const studyAccountRef={current:account}, progressDayRef={current:day}, confirmedStreakDayRef={current:null};
 const deps={user:{id:account},singaporeDay:()=>day,studyAccountRef,progressDayRef,confirmedStreakDayRef,
 flushReviewQueue:async()=>{if(opts.switchDuringFlush)studyAccountRef.current="B";return {remaining:opts.pending?1:0,flushed:opts.pending?0:1}},
 markRetentionDirty:()=>dirty++,refreshGoalLocal:()=>{},
 supabase:{rpc:(name,params)=>{assert.equal(name,"update_streak");assert.equal(params.target_user_id,"A");calls++;return {abortSignal:async()=>{if(opts.switchDuringRPC)studyAccountRef.current="B";if(opts.rollDuringRPC)day="2027-01-01";return {data:opts.result??57,error:opts.error??null}}}}},
 setStreak:n=>saves.push(n),setConfirmedGoal:v=>saves.push(v),invalidateStreak:()=>{},signalConfirmedStudyStreak:()=>{},checkBadgesCached:async()=>{},activeRef:{current:false},takeAwardedBadges:()=>[],setBadgeQueue:()=>{},JLPT_BADGE_LEVELS:{},enqueueExtra:()=>{}};
 const fn=new Function(...Object.keys(deps), code+";return updateStreak;")(...Object.values(deps));
 return {fn,calls:()=>calls,saves,confirmedStreakDayRef};
}
test("confirmed continuation surfaces exact server count rather than day one",async()=>{const f=fixture();assert.equal(await f.fn(),57);assert.deepEqual(f.saves,[57,{userId:"A",day:"2026-12-31",count:57}]);assert.equal(f.calls(),1)});
test("actual restart may display one only when server confirms it",async()=>{const f=fixture({result:1});assert.equal(await f.fn(),1);assert.equal(f.saves[1].count,1)});
test("pending local events do not trigger a streak award",async()=>{const f=fixture({pending:true});assert.equal(await f.fn(),undefined);assert.equal(f.calls(),0);assert.deepEqual(f.saves,[])});
test("RPC rejection or invalid zero cannot publish a streak",async()=>{for(const opts of [{error:"rejected"},{result:0},{result:-1},{result:1.5}]){const f=fixture(opts);assert.equal(await f.fn(),undefined);assert.deepEqual(f.saves,[])}});
test("account switches and midnight during request never publish stale result",async()=>{for(const opts of [{switchDuringFlush:true},{switchDuringRPC:true},{rollDuringRPC:true}]){const f=fixture(opts);assert.equal(await f.fn(),undefined);assert.deepEqual(f.saves,[])}});
test("recap counts only a confirmed same-user same-day snapshot",()=>{const expr=study.match(/const goalStreak = (.*);/)[1];const get=new Function("confirmedGoal","user","goalDay","return "+expr);const record={userId:"A",day:"2026-12-31",count:57};assert.equal(get(null,{id:"A"},"2026-12-31"),0);assert.equal(get(record,{id:"B"},"2026-12-31"),0);assert.equal(get(record,{id:"A"},"2027-01-01"),0);assert.equal(get(record,{id:"A"},"2026-12-31"),57);assert.match(study,/goalStreak > 0 \? `\$\{goalStreak\} Day Streak` : recapBadgeTimedOut \? "Goal reached!" : "Loading…"/);assert.doesNotMatch(study,/previewStreak|earned locally|Syncing to cloud/);assert.match(study,/profileConfirmedToday && confirmedStreakDayRef.current !== todaySg/);});
test("seamless copy preserves actionable offline/retry and no routine syncing promotion",()=>{const routine=read("src/components/DailyJapaneseRoutine.tsx"),reading=read("src/components/ReadingAloudDrill.tsx"),dash=read("src/components/Dashboard.tsx");assert.doesNotMatch(routine,/Waiting to sync|Retry sync|awaiting validation|>Synced</);assert.match(routine,/Keep this tab open/);assert.match(routine,/showPending=routine.memoryOnly\|\|routine.status==="offline"\|\|routine.status==="error"/);assert.equal((routine.match(/showPending&&routine.pending\[id\]>0/g)||[]).length,2);assert.match(routine,/routine.status==="error"\|\|routine.status==="offline"/);assert.doesNotMatch(reading,/Syncing…|Synced to your account|Retry sync/);assert.match(reading,/Review pending change/);assert.match(dash,/"Checking streak…" : "Check Streak"/);assert.match(dash,/flushReviewQueue/);assert.match(study,/streakRequestDay.current !== todaySg && !streakSyncingRef.current/);assert.match(study,/streakSyncingRef.current = busy/);});

test("recap badge timer is 30 seconds and cleans up on confirmation, dismiss or change",()=>{
 const start=study.indexOf("  useEffect(() => {\n    if (!showRecap || goalStreak > 0) return;");
 const end=study.indexOf("\n  useEffect",start+10);assert.ok(start>=0&&end>start);
 const effect=study.slice(start,end);
 let callbacks=new Map(),id=0,clock=0,current=null,ready=null;
 const window={setTimeout(fn,ms){callbacks.set(++id,{fn,due:clock+ms});return id;},clearTimeout(n){callbacks.delete(n);}};
 function render(showRecap,goalStreak,event){current?.();let cleanup;new Function("useEffect","showRecap","goalStreak","activeCelebration","window","setTimedOutRecap",effect)(fn=>{cleanup=fn()},showRecap,goalStreak,event,window,v=>{ready=v});current=cleanup;}
 function advance(ms){clock+=ms;for(const [id,v] of callbacks){if(v.due<=clock){callbacks.delete(id);v.fn()}}}
 const a={userId:"A",day:"2026-12-31"},b={userId:"B",day:"2026-12-31"};
 render(true,0,a);advance(29999);assert.equal(ready,null);advance(1);assert.equal(ready,a);
 render(false,0,null);assert.equal(callbacks.size,0);render(true,0,b);assert.notEqual(ready,b);advance(1000);render(true,5,b);advance(30000);assert.notEqual(ready,b);
 render(true,0,b);render(false,0,null);advance(30000);assert.notEqual(ready,b);assert.equal(callbacks.size,0);
 const next={userId:"A",day:"2027-01-01"};render(true,0,next);advance(30000);assert.equal(ready,next);
 assert.match(study,/activeCelebration.userId === user\?\.id && activeCelebration.day === goalDay/);
 assert.doesNotMatch(study,/Retry streak sync|Streak not updated yet|streakSyncFailed/);
 assert.match(study,/onClick=\{dismissCelebration\}/);assert.match(study,/setTimeout\(\(\) => setTimedOutRecap\(activeCelebration\), 30000\)/);
});
test("Home hides unknown, pending or wrong-day streak; normal no-goal verified zero remains ready",()=>{
 const dash=read("src/components/Dashboard.tsx");
 const expr=dash.match(/const streakReady = (.*);/)[1];
 const ready=new Function("streakPending","streakStatus","user","streakDay","return "+expr);
 const status={userId:"A",day:"2026-12-31",status:"ready"};
 assert.equal(ready(true,status,{id:"A"},"2026-12-31"),false);
 assert.equal(ready(false,status,{id:"A"},"2026-12-31"),true);
 assert.equal(ready(false,status,{id:"B"},"2026-12-31"),false);
 assert.equal(ready(false,status,{id:"A"},"2027-01-01"),false);
 assert.equal(ready(false,null,{id:"A"},"2026-12-31"),false);
 assert.match(dash,/streakReady \? `\$\{streak\} day streak` : streakUnavailable \? "Streak unavailable" : "Loading…"/);
 assert.match(dash,/streakReady && streak > 0/);
 assert.match(dash,/confirmedDuringLoad !== confirmedAtStart/);
 assert.match(dash,/data.last_review_date!==day/);
 assert.match(dash,/attempts<3/);
 assert.match(dash,/if \(!needsReconciliation&&!isStudyStreakPending\(userId\)&&!readReviewQueue\(userId\).length\) return/);
 assert.match(dash,/"Checking streak…" : "Check Streak"/);
});
test("pending marker scoped to exact account/day, survives re-entry, only verified count clears it",()=>{
 const lib=read("src/lib/activityReads.ts"),start=lib.indexOf("export const STUDY_STREAK_CONFIRMED"),end=lib.indexOf("type StruggleRow",start);
 const code=ts.transpileModule(lib.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 let day="2026-12-31",storage=new Map(),events=[],invalidations=0,injectAfterRead=false;
 const deps={exports:{},sgActivityDay:()=>day,localStorage:{getItem:k=>{const prior=storage.get(k);if(injectAfterRead){storage.set(k,"1");injectAfterRead=false;}return prior;},setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},window:{dispatchEvent:e=>events.push(e)},CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts.detail}},invalidateStreak:()=>invalidations++};
 new Function(...Object.keys(deps),code)(...Object.values(deps));const {isStudyStreakPending,signalPendingStudyStreak,signalConfirmedStudyStreak}=deps.exports;
 signalPendingStudyStreak("A",day);assert.equal(isStudyStreakPending("A"),true);assert.equal(isStudyStreakPending("B"),false);assert.equal(storage.size,1);
 assert.equal(signalConfirmedStudyStreak("A",day,0),false);assert.equal(isStudyStreakPending("A"),true);
 assert.equal(signalConfirmedStudyStreak("A",day,4),false);assert.equal(isStudyStreakPending("A"),true);
 signalConfirmedStudyStreak("A",day,5,true);assert.equal(isStudyStreakPending("A"),false);assert.equal(storage.size,0);assert.equal(invalidations,1);assert.equal(events.at(-1).detail.count,5);
 // A second tab may write the marker between the generic publisher’s read and publication. Generic publication never removes markers.
 injectAfterRead=true;assert.equal(signalConfirmedStudyStreak("A",day,4),true);assert.equal(isStudyStreakPending("A"),true);assert.equal(signalConfirmedStudyStreak("A",day,5,true),true);
 signalPendingStudyStreak("A",day);day="2027-01-01";assert.equal(isStudyStreakPending("A"),false);assert.equal(isStudyStreakPending("A","2026-12-31"),false);
});

test("Home recovers pending milestone after recap dismissal, validates credited date and stops on success",async()=>{
 const dash=read("src/components/Dashboard.tsx");
 const start=dash.indexOf("  useEffect(() => {",dash.indexOf("// Recover durable queued reviews"));
 const end=dash.indexOf("\n  useEffect",start+10);assert.ok(start>=0&&end>start);
 const code=ts.transpileModule(dash.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 function fixture({pending=true,queued=1,credited="2026-12-31",markDuringReconcile=false}={}){
  const day="2026-12-31";let calls=0,flushes=0,profileReads=0,events=[],timers=new Map(),i=0,cleanup,accountRef={current:"A"};
  const deps={useEffect:fn=>{cleanup=fn()},user:{id:"A"},active:true,dashboardAccountRef:accountRef,navigator:{onLine:true},
   readReviewQueue:()=>Array(queued).fill({}),isStudyStreakPending:()=>pending,flushReviewQueue:async()=>{flushes++;queued=0;return {remaining:0,flushed:1}},
   invalidateStreak:()=>{},invalidateBadges:()=>{},singaporeDay:()=>day,reconcileStreakCached:async()=>{calls++;if(markDuringReconcile)pending=true;return 4},confirmedStudyStreakRef:{current:null},
   supabase:{from:()=>({select:()=>({eq:()=>({abortSignal:()=>({maybeSingle:async()=>{profileReads++;return {data:{streak_count:5,last_review_date:credited},error:null}}})})})})},
   signalConfirmedStudyStreak:(userId,d,count,todayCredited)=>{if(pending&&!todayCredited)return false;events.push({userId,day:d,count});pending=false;return true},
   setTimeout:fn=>{timers.set(++i,fn);return i},clearTimeout:n=>timers.delete(n),window:{addEventListener(){},removeEventListener(){}},document:{addEventListener(){},removeEventListener(){}},STUDY_STREAK_PENDING:"pending"};
  new Function(...Object.keys(deps),code)(...Object.values(deps));
  return {timers,events,stats:()=>({calls,flushes,profileReads}),close:()=>cleanup(),advance:()=>{const [id,fn]=timers.entries().next().value;timers.delete(id);fn()},credit:()=>{credited=day}};
 }
 const drain=()=>new Promise(resolve=>setImmediate(resolve));
 const f=fixture({credited:"2026-12-30"});await drain();assert.deepEqual(f.stats(),{calls:1,flushes:1,profileReads:1});assert.equal(f.events.length,0);assert.equal(f.timers.size,1);
 f.credit();f.advance();await drain();assert.deepEqual(f.events,[{userId:"A",day:"2026-12-31",count:5}]);assert.equal(f.timers.size,0);f.close();
 const g=fixture({pending:false,queued:0});await drain();assert.deepEqual(g.stats(),{calls:0,flushes:0,profileReads:0});assert.equal(g.timers.size,0);g.close();
 const h=fixture({credited:"2026-12-30"});await drain();h.close();assert.equal(h.timers.size,0);
 const race=fixture({pending:false,queued:1,credited:"2026-12-30",markDuringReconcile:true});await drain();assert.equal(race.stats().profileReads,1);assert.equal(race.events.length,0);assert.equal(race.timers.size,1);race.credit();race.advance();await drain();assert.deepEqual(race.events,[{userId:"A",day:"2026-12-31",count:5}]);race.close();
});

test("manual Home Check Streak cannot erase a goal marker created during reconciliation",async()=>{
 const dash=read("src/components/Dashboard.tsx"),start=dash.indexOf("  const syncStreak = async () => {"),end=dash.indexOf("  // Hydrate once auth",start);
 assert.ok(start>=0&&end>start);
 const code=ts.transpileModule(dash.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 function fixture(credited){
  let pending=false,profileReads=0,signals=[],status=[],messages=[],dataChanges=0;
  const day="2026-12-31";
  const deps={user:{id:"A"},streakSyncing:false,setStreakSyncing:()=>{},setStreakSyncResult:v=>messages.push(v),flushReviewQueue:async()=>({remaining:0,flushed:0}),invalidateStreak:()=>{},invalidateBadges:()=>{},dashboardAccountRef:{current:"A"},singaporeDay:()=>day,isStudyStreakPending:()=>pending,confirmedStudyStreakRef:{current:null},
   reconcileStreakCached:async()=>{pending=true;return 4},
   supabase:{from:()=>({select:()=>({eq:()=>({abortSignal:()=>({maybeSingle:async()=>{profileReads++;return {data:{streak_count:5,last_review_date:credited},error:null}}})})})})},
   data:{streak:3},signalConfirmedStudyStreak:(userId,d,count,proof)=>{if(pending&&!proof)return false;signals.push({count,proof});pending=false;return true},setStreakStatus:v=>status.push(v),setData:()=>dataChanges++,_dashboardCache:new Map(),saveDashboardCache:()=>{}};
  return {run:new Function(...Object.keys(deps),code+";return syncStreak")(...Object.values(deps)),read:()=>({pending,profileReads,signals,status,messages,dataChanges})};
 }
 const old=fixture("2026-12-30");await old.run();assert.equal(old.read().pending,true);assert.equal(old.read().profileReads,1);assert.equal(old.read().signals.length,0);assert.equal(old.read().dataChanges,0);assert.equal(old.read().messages.at(-1).failed,true);
 const verified=fixture("2026-12-31");await verified.run();assert.equal(verified.read().pending,false);assert.deepEqual(verified.read().signals,[{count:5,proof:true}]);assert.equal(verified.read().dataChanges,1);
});
