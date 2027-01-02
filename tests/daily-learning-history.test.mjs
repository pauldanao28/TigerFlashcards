import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {historyDays,shiftHistoryDay,parseDailyRows,dailyRecorded,parseSkillHistory,FIRST_FULL_SKILL_DAY,historyChartLabel,historyReadIsCurrent,resolveHistorySelection,watchHistoryDay} from "../src/lib/dailyLearningHistory.ts";
const days=historyDays("2027-01-02");
test("bounded SG 14-day calendar across year",()=>{assert.equal(days.length,14);assert.equal(days[0],"2027-01-02");assert.equal(days[13],"2026-12-20");assert.equal(shiftHistoryDay(days,days[0],-1),days[0]);assert.equal(shiftHistoryDay(days,days[13],1),days[13]);assert.equal(shiftHistoryDay(days,days[0],1),"2027-01-01")});
test("missing rows differ from recorded zero, errors and loading",()=>{const data=parseDailyRows([{study_date:days[0],count:0},{study_date:days[1],count:12}],"study_date",days);assert.equal(dailyRecorded({status:"ready",data},days[0]),0);assert.equal(dailyRecorded({status:"ready",data},days[1]),12);assert.equal(dailyRecorded({status:"ready",data},days[2]),null);assert.equal(dailyRecorded({status:"error"},days[0]),null);assert.equal(dailyRecorded({status:"loading"},days[0]),null)});
test("mastery events are independent from reviews",()=>{const data=parseDailyRows([{mastery_date:days[0],count:5}],"mastery_date",days);assert.equal(dailyRecorded({status:"ready",data},days[0]),5)});
test("invalid aggregate and duplicate days fail closed",()=>{for(const rows of [null,[{study_date:"2026-01-01",count:1}],[{study_date:days[0],count:-1}],[{study_date:days[0],count:2},{study_date:days[0],count:3}]])assert.throws(()=>parseDailyRows(rows,"study_date",days))});
test("summary validates all five skills and full coverage boundary",()=>{assert.equal(FIRST_FULL_SKILL_DAY,"2026-12-31");const counts={vocabulary:12,grammar:0,reading:1,listening:2,speaking:3};assert.deepEqual(parseSkillHistory(counts),counts);assert.throws(()=>parseSkillHistory({...counts,speaking:undefined}));assert.throws(()=>parseSkillHistory({...counts,vocabulary:-1}))});
test("actual components query once on demand, no writes, preserve chart tabs",()=>{const child=readFileSync(new URL("../src/components/DailyLearningGains.tsx",import.meta.url),"utf8"),dashboard=readFileSync(new URL("../src/components/Dashboard.tsx",import.meta.url),"utf8");assert.match(child,/\.eq\("user_id",account\)\.gte\("mastery_date",days\[13\]\)\.lte\("mastery_date",days\[0\]\)/);assert.match(child,/\.limit\(14\)/);assert.match(child,/selected===today\|\|selected<FIRST_FULL_SKILL_DAY\|\|attempted.current.has\(selected\)/);assert.match(child,/routine.account===account&&routine.day===selected/);assert.match(child,/routine.status==="synced"/);assert.doesNotMatch(child,/\.(insert|upsert|update|delete)\(/);assert.match(dashboard,/historyScope.account===user\?\.id/);assert.match(dashboard,/historyTab === "flashcards"/);assert.match(dashboard,/historyTab === "quizzes"/);assert.match(dashboard,/day=studyGoalDay\(\)/)});

test("today follows the SG boundary; explicit historical dates persist within the bounded range",()=>{
  assert.equal(resolveHistorySelection(null,"2027-01-02"),"2027-01-02");
  assert.equal(resolveHistorySelection(null,"2027-01-03"),"2027-01-03");
  assert.equal(resolveHistorySelection("2027-01-01","2027-01-03"),"2027-01-01");
  assert.equal(resolveHistorySelection("2026-12-20","2027-01-03"),"2027-01-03");
});
test("Singapore midnight wake once, resume catches suspended timer, cleanup stops callbacks",()=>{
  let now=Date.parse("2027-01-02T15:59:59.999Z"),id=0,changes=0;
  const timers=new Map();
  const clock={now:()=>now,schedule:(fn,delay)=>{timers.set(++id,{fn,delay});return id},cancel:key=>timers.delete(key)};
  const readDay=()=>new Date(now+8*3600000).toISOString().slice(0,10);
  const watch=watchHistoryDay(readDay(),readDay,()=>changes++,clock);
  assert.equal(timers.size,1);assert.equal([...timers.values()][0].delay,26);
  now=Date.parse("2027-01-02T16:00:00.025Z");[...timers.values()][0].fn();
  assert.equal(changes,1);assert.equal(timers.size,1);
  watch.wake();assert.equal(changes,1);
  // Browser slept through two dates; one current-day refetch, no replay.
  now=Date.parse("2027-01-04T16:00:00.025Z");watch.wake();
  assert.equal(changes,2);assert.equal(timers.size,1);
  const stale=[...timers.values()][0].fn;
  watch.close();stale();watch.wake();assert.equal(timers.size,0);assert.equal(changes,2);
  const reopened=watchHistoryDay("2027-01-02",readDay,()=>changes++,clock);
  assert.equal(changes,3);reopened.close();
});
test("late response from prior account, day or request cannot overwrite current window",()=>{
  const started={account:"a",day:"2027-01-02",run:2};
  assert.equal(historyReadIsCurrent(started,"a","2027-01-02",2),true);
  assert.equal(historyReadIsCurrent(started,"b","2027-01-02",2),false);
  assert.equal(historyReadIsCurrent(started,"a","2027-01-03",2),false);
  assert.equal(historyReadIsCurrent(started,"a","2027-01-02",3),false);
});
test("chart labels treat ISO SG day as date-only independent of device timezone",()=>{
  for(const tz of ["America/Los_Angeles","Asia/Singapore","Pacific/Auckland"]){
    const previous=process.env.TZ;
    try{process.env.TZ=tz;assert.deepEqual(historyChartLabel("2027-01-02"),{weekday:"Sat",day:2})}
    finally{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous}
  }
});
test("Dashboard uses rollover watcher, preserves tab and selected day, aborts old request, keys child by new run",()=>{
  const dashboard=readFileSync(new URL("../src/components/Dashboard.tsx",import.meta.url),"utf8");
  assert.match(dashboard,/watchHistoryDay\(historyScope.day,studyGoalDay,\(\)=>\{void fetchHistory\(false\)\}\)/);
  assert.match(dashboard,/if\(resetView\)\{setHistoryTab\("flashcards"\);setHistorySelection\(null\)\}/);
  assert.match(dashboard,/if\(!current\(\)\)return/);
  assert.match(dashboard,/historyController.current\?\.abort\(\)/);
  assert.match(dashboard,/key=\{historyScope.run\}[^>]*selection=\{historySelection\}/);
  assert.match(dashboard,/document.addEventListener\("visibilitychange",resume\)/);
  assert.match(dashboard,/historyChartLabel\(day.study_date\).weekday/);
});
