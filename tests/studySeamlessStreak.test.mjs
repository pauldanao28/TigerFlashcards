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
 setStreak:n=>saves.push(n),setConfirmedGoal:v=>saves.push(v),invalidateStreak:()=>{},checkBadgesCached:async()=>{},activeRef:{current:false},takeAwardedBadges:()=>[],setBadgeQueue:()=>{},JLPT_BADGE_LEVELS:{},enqueueExtra:()=>{}};
 const fn=new Function(...Object.keys(deps), code+";return updateStreak;")(...Object.values(deps));
 return {fn,calls:()=>calls,saves,confirmedStreakDayRef};
}
test("confirmed continuation surfaces exact server count rather than day one",async()=>{const f=fixture();assert.equal(await f.fn(),57);assert.deepEqual(f.saves,[57,{userId:"A",day:"2026-12-31",count:57}]);assert.equal(f.calls(),1)});
test("actual restart may display one only when server confirms it",async()=>{const f=fixture({result:1});assert.equal(await f.fn(),1);assert.equal(f.saves[1].count,1)});
test("pending local events do not trigger a streak award",async()=>{const f=fixture({pending:true});assert.equal(await f.fn(),undefined);assert.equal(f.calls(),0);assert.deepEqual(f.saves,[])});
test("RPC rejection or invalid zero cannot publish a streak",async()=>{for(const opts of [{error:"rejected"},{result:0},{result:-1},{result:1.5}]){const f=fixture(opts);assert.equal(await f.fn(),undefined);assert.deepEqual(f.saves,[])}});
test("account switches and midnight during request never publish stale result",async()=>{for(const opts of [{switchDuringFlush:true},{switchDuringRPC:true},{rollDuringRPC:true}]){const f=fixture(opts);assert.equal(await f.fn(),undefined);assert.deepEqual(f.saves,[])}});
test("recap counts only a confirmed same-user same-day snapshot",()=>{const expr=study.match(/const goalStreak = (.*);/)[1];const get=new Function("confirmedGoal","user","goalDay","return "+expr);const record={userId:"A",day:"2026-12-31",count:57};assert.equal(get(null,{id:"A"},"2026-12-31"),0);assert.equal(get(record,{id:"B"},"2026-12-31"),0);assert.equal(get(record,{id:"A"},"2027-01-01"),0);assert.equal(get(record,{id:"A"},"2026-12-31"),57);assert.match(study,/goalStreak > 0 \? `\$\{goalStreak\} Day Streak` : "Goal reached!"/);assert.doesNotMatch(study,/previewStreak|earned locally|Syncing to cloud/);assert.match(study,/profileConfirmedToday && confirmedStreakDayRef.current !== todaySg/);});
test("seamless copy preserves actionable offline/retry and no routine syncing promotion",()=>{const routine=read("src/components/DailyJapaneseRoutine.tsx"),reading=read("src/components/ReadingAloudDrill.tsx"),dash=read("src/components/Dashboard.tsx");assert.doesNotMatch(routine,/Waiting to sync|Retry sync|awaiting validation|>Synced</);assert.match(routine,/Keep this tab open/);assert.match(routine,/showPending=routine.memoryOnly\|\|routine.status==="offline"\|\|routine.status==="error"/);assert.equal((routine.match(/showPending&&routine.pending\[id\]>0/g)||[]).length,2);assert.match(routine,/routine.status==="error"\|\|routine.status==="offline"/);assert.doesNotMatch(reading,/Syncing…|Synced to your account|Retry sync/);assert.match(reading,/Review pending change/);assert.match(dash,/"Checking streak…" : "Check Streak"/);assert.match(dash,/flushReviewQueue/);assert.match(study,/streakRequestDay.current !== todaySg && !streakSyncingRef.current/);assert.match(study,/streakSyncingRef.current = busy/);});
