import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const dashboard=fs.readFileSync(new URL("../src/components/Dashboard.tsx",import.meta.url),"utf8");
const studyGoalBounds=day=>{const start=Date.parse(day+"T00:00:00+08:00");return {start:new Date(start).toISOString(),end:new Date(start+86400000).toISOString()}};
function mountDashboardEffect(src,{localeDay="2027-01-01",canonicalDay="2027-01-01",rpcDay="2027-01-01",authError=false,queryError=false,timeoutError=false,dayError=false}={}){
  const start=src.indexOf("  useEffect(() => {\n    if (!user || !active) return;");
  const end=src.indexOf("  }, [user?.id, loadAttempt, active, streakDay]);",start);
  assert.ok(start>=0&&end>start);
  const body=src.slice(start+"  useEffect(() => {".length,end)
    .replace(/let accuracyRefreshTimer: ReturnType<typeof setTimeout> \| undefined;/g,"let accuracyRefreshTimer;")
    .replace(/let accuracyAuthSubscription: \{unsubscribe:\(\)=>void\} \| undefined;/g,"let accuracyAuthSubscription;")
    .replace(/let accuracyDayTimer: ReturnType<typeof setTimeout> \| undefined;/g,"let accuracyDayTimer;")
    .replace("(event: Event)","(event)").replace("(event as CustomEvent<{account:string}>)","event").replace("(event: StorageEvent)","(event)")
    .replace("null as Error|null","null").replace("const fresh: ProfileScores","const fresh").replace("confirmedDuringLoad!.count","confirmedDuringLoad.count");
  let rpc=0,queries=0,painted=null,streakReady=false,loadFailed=false,badges=0,accuracy=null,timers=[],listeners=new Set(),unsubscribed=false;
  const fakeDate=class extends Date{toLocaleDateString(){return rpcDay}};
  const fakeController=class {constructor(){this.signal={aborted:false}}abort(){this.signal.aborted=true}};
  const fakeSignal={timeout:()=>{if(timeoutError)throw Error("unsupported timeout");return {aborted:false}}};
  const sdk={auth:{onAuthStateChange(){if(authError)throw Error("optional subscription unavailable");return {data:{subscription:{unsubscribe(){unsubscribed=true}}}}}},rpc(name,params){assert.equal(name,"get_dashboard_data");assert.equal(params.p_today,rpcDay);rpc++;return {abortSignal:()=>Promise.resolve({data:{daily_count:3,deck_size:10,streak:5},error:null})}},from(name){assert.equal(name,"study_review_events");queries++;if(queryError)throw Error("secondary read unavailable");const q={select:()=>q,eq:()=>q,gte:()=>q,lt:()=>q,limit:()=>q,abortSignal:()=>Promise.resolve({data:[{passed:true},{passed:false},{passed:true}],count:3,error:null})};return q}};
  const ev={addEventListener:(k,f)=>listeners.add(f),removeEventListener:(k,f)=>listeners.delete(f)};
  const noop=()=>{},names="user active dashboardActiveRef dashboardAccountRef singaporeDay studyGoalDay todayAccuracyQueueState hasTodayReviewPersistenceFailure noteTodayReviewPersistenceFailure setTodayAccuracy setLoadAttempt setTimeout clearTimeout navigator document window supabase COUNT_SOURCE_UPDATED studyGoalBounds confirmedStudyStreakRef setStreakStatus setLoadFailed peekReconciledStreak reconcileStreakCached setDoneTodayQuizzes _dashboardCache saveDashboardCache rememberProfileName setData canReadTodayAccuracy settleBeforeAbort verifiedTodayAccuracy checkBadgesCached takeAwardedBadges setBadgeQueue JLPT_BADGE_LEVELS claimCelebration setAchievementQueue Date AbortController AbortSignal console".split(" ");
  const values=[{id:"a"},true,{current:true},{current:"a"},()=>localeDay,()=>{if(dayError)throw Error("day unavailable");return canonicalDay},()=>"empty",()=>false,noop,v=>{accuracy=v},noop,fn=>{const id={fn};timers.push(id);return id},id=>{timers=timers.filter(t=>t!==id)}, {onLine:true},{visibilityState:"visible",...ev},ev,sdk,"count",studyGoalBounds,{current:null},v=>{streakReady=v?.status==="ready"},v=>{loadFailed=v},()=>undefined,async()=>5,noop,new Map(),noop,noop,v=>{painted=v},(n,d,s,current)=>n>0&&d===s&&current,p=>Promise.resolve(p),()=>67,async()=>{badges++},()=>[],noop,{},noop,noop,fakeDate,fakeController,fakeSignal,{warn:noop,error:noop}];
  const cleanup=new Function(...names,body)(...values);
  return {cleanup,async settle(){for(let i=0;i<20;i++)await Promise.resolve()},get rpc(){return rpc},get queries(){return queries},get painted(){return painted},get streakReady(){return streakReady},get loadFailed(){return loadFailed},get badges(){return badges},get accuracy(){return accuracy},get timers(){return timers.length},get listeners(){return listeners.size},get unsubscribed(){return unsubscribed}};
}
test("actual full Home load effect survives non-ISO localized streak day, preserves original RPC day",async()=>{
  const m=mountDashboardEffect(dashboard,{localeDay:"1/1/2027"});
  await m.settle();assert.equal(m.rpc,1);assert.equal(m.painted.daily_count,3);assert.equal(m.streakReady,true);assert.equal(m.badges,1);assert.equal(m.loadFailed,false);m.cleanup();assert.equal(m.listeners,0);assert.equal(m.timers,0);
});
test("actual malformed optional date or auth setup failure cannot block Home",async()=>{
  for(const opts of [{canonicalDay:"not-a-date"},{authError:true},{dayError:true}]){
    const m=mountDashboardEffect(dashboard,opts);await m.settle();assert.equal(m.rpc,1);assert.equal(m.painted.daily_count,3);assert.equal(m.queries,0);assert.equal(m.accuracy,null);assert.equal(m.loadFailed,false);assert.equal(m.streakReady,true);assert.equal(m.badges,1);m.cleanup();assert.equal(m.listeners,0);assert.equal(m.timers,0);
  }
});
test("actual optional synchronous query or timeout failure cannot affect loaded Home or its streak",async()=>{
  for(const opts of [{queryError:true},{timeoutError:true}]){
    const m=mountDashboardEffect(dashboard,opts);await m.settle();assert.equal(m.rpc,1);assert.equal(m.painted.daily_count,3);assert.equal(m.streakReady,true);assert.equal(m.badges,1);assert.equal(m.loadFailed,false);assert.equal(m.accuracy,null);m.cleanup();
  }
});
test("normal actual Home effect still computes optional daily accuracy and cleans up",async()=>{
  const m=mountDashboardEffect(dashboard);await m.settle();assert.equal(m.rpc,1);assert.equal(m.queries,1);assert.equal(m.accuracy.percent,67);assert.equal(m.painted.daily_count,3);assert.equal(m.streakReady,true);m.cleanup();assert.equal(m.unsubscribed,true);assert.equal(m.listeners,0);assert.equal(m.timers,0);
});
