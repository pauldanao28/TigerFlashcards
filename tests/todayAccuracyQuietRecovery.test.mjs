import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {canReadTodayAccuracy,verifiedTodayAccuracy} from "../src/lib/todayAccuracy.ts";
const ok=a=>({data:a.map(passed=>({passed})),count:a.length,error:null});
test("daily accuracy uses only complete confirmed event rows; zero is real",()=>{
  assert.equal(verifiedTodayAccuracy(3,ok([true,false,true])),67);
  assert.equal(verifiedTodayAccuracy(2,ok([false,false])),0);
  assert.equal(verifiedTodayAccuracy(2,ok([true,true])),100);
  for(const [n,r] of [[0,ok([])],[3,ok([true,true])],[2,ok([true,true,true])],[2,{...ok([true,true]),count:3}],[2,{...ok([true,true]),error:{}}],[2,ok([true,1])],[2,{...ok([true,true]),count:null}],[2,{...ok([true,true]),data:null}]]) assert.equal(verifiedTodayAccuracy(n,r),null);
  assert.equal(canReadTodayAccuracy(3,"2027-01-01","2027-01-01",true),true);
  assert.equal(canReadTodayAccuracy(3,"2027-01-01","2027-01-02",true),false);
  assert.equal(canReadTodayAccuracy(3,"2027-01-01","2027-01-01",false),false);
  assert.equal(canReadTodayAccuracy(1001,"2027-01-01","2027-01-01",true),false);
});
const dashboard=fs.readFileSync(new URL("../src/components/Dashboard.tsx",import.meta.url),"utf8");
const study=fs.readFileSync(new URL("../src/components/StudyView.tsx",import.meta.url),"utf8");
test("Home reads optional exact own daily cohort after core paint and only for current scope",()=>{
  const load=dashboard.slice(dashboard.indexOf("setData(fresh);"),dashboard.indexOf("// A freshly observed profile"));
  assert.match(load,/accuracyGeneration===accuracyAtStart/);
  assert.match(load,/dashboardAccountRef.current===user.id/);
  assert.match(load,/!readReviewQueue\(user.id\).length/);
  assert.match(load,/studyGoalBounds\(today\)/);
  assert.match(load,/\.select\("passed",\{count:"exact"\}\)\.eq\("user_id",user.id\)\.gte\("reviewed_at",start\)\.lt\("reviewed_at",end\)\.limit\(fresh.daily_count\)/);
  assert.match(load,/AbortSignal.timeout\(5000\)/);
  assert.match(load,/if \(!accuracyCurrent\(\) \|\| signal.aborted\) return/);
  assert.match(dashboard,/todayAccuracy\.reviewed === daily_count/);
  assert.match(dashboard,/accuracyPercent === null \? "—"/);
  assert.doesNotMatch(dashboard,/Reviews Remaining/);
});
function mockRecovery({initial=1,online=true}={}){
  let remaining=initial,calls=0,status=false,timers=[],activeRef={current:true},studyAccountRef={current:"a"};
  const listeners=new Map(),navigator={onLine:online},document={visibilityState:"visible",addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k)},window={addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k)};
  const start=study.indexOf("  useEffect(() => {",study.indexOf("// Keep durable review/score retries quiet"));
  const end=study.indexOf("  }, [user?.id,active,hasQueuedWrites",start);
  const body=study.slice(start+"  useEffect(() => {".length,end).replace("let timer:ReturnType<typeof setTimeout>|undefined;","let timer;");
  const names="user active activeRef studyAccountRef navigator document window readScoreQueue readReviewQueue setPendingSyncCount setProgressSaveDelayed setIsOnline recentReviewCache flushScoreQueue flushReviewQueue scoreMountedRef markRetentionDirty invalidateBadges invalidateDeckForAccount refreshDeckRef refreshGoalLocal setTimeout clearTimeout".split(" ");
  const noop=()=>{},values=[{id:"a"},true,activeRef,studyAccountRef,navigator,document,window,()=>Array(remaining).fill("q"),()=>[],noop,v=>{status=v},noop,{current:{observeQueued:noop}},async()=>{calls++;return {remaining,flushed:0}},async()=>({remaining:0,flushed:0}),{current:true},noop,noop,noop,{current:noop},noop,fn=>{const t={fn,cancelled:false};timers.push(t);return t},t=>t.cancelled=true];
  const cleanup=new Function(...names,body)(...values);
  const settle=async()=>{for(let i=0;i<10;i++)await Promise.resolve()};
  return {cleanup,settle,get calls(){return calls},get status(){return status},timers,listeners,activeRef,studyAccountRef,navigator,document,setRemaining:n=>{remaining=n},async advance(){const t=timers.shift();if(t&&!t.cancelled)t.fn();await settle()}};
}
test("actual recovery effect has bounded background retries and durable warning",async()=>{
  const m=mockRecovery();await m.settle();assert.equal(m.calls,1);
  await m.advance();assert.equal(m.calls,2);
  await m.advance();assert.equal(m.calls,3);assert.equal(m.status,true);
  await m.advance();assert.equal(m.calls,3);
  m.setRemaining(0);m.listeners.get("focus")();await m.settle();assert.equal(m.status,false);assert.equal(m.calls,3);
  m.cleanup();assert.equal(m.listeners.size,0);
});
test("actual recovery effect avoids empty/offline and stale route/account retries",async()=>{
  const empty=mockRecovery({initial:0});await empty.settle();assert.equal(empty.calls,0);empty.cleanup();
  const offline=mockRecovery({online:false});await offline.settle();assert.equal(offline.calls,0);
  offline.navigator.onLine=true;offline.listeners.get("online")();await offline.settle();assert.equal(offline.calls,1);offline.cleanup();await offline.advance();assert.equal(offline.calls,1);
  const stale=mockRecovery();await stale.settle();stale.studyAccountRef.current="b";await stale.advance();assert.equal(stale.calls,1);stale.cleanup();
});
test("history keeps scoped cache, bounded retry and truthful neutral fallback",()=>{
  assert.match(study,/!view\?\.fresh&&!readReviewQueue\(scope.account\).length&&historyAttempts<2/);
  assert.match(study,/historyAttempts===1\?2000:8000/);
  assert.match(study,/cancelled=true;clearHistoryRetry\(\)/);
  assert.match(study,/Last available reviews/);
  assert.match(study,/aria-label="Recent reviews not available">—/);
  assert.doesNotMatch(study,/Retry history|Sync pending|awaiting server verification/);
  assert.match(study,/Review not saved/);
});