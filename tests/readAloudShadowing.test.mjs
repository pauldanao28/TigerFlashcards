import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {shadowingSentences,createShadowCursor,advanceShadowCursor,settleShadowPass,restartShadowPass,setShadowLookup,createShadowSpeech} from "../src/lib/shadowingSession.ts";
test("split uses existing sentence boundaries, preserves Japanese punctuation and excludes blank/punctuation-only lines",()=>{
 const text="朝ご飯を食べます。\n\n学校へ行きます！\n！？\n帰ります。";
 assert.deepEqual(shadowingSentences(text),["朝ご飯を食べます。","学校へ行きます！","帰ります。"]);
});
test("manual Next is sequential, Replay never changes count, rapid Finish only once and explicit next pass",()=>{
 let cursor=createShadowCursor(3),writes=0;
 cursor=advanceShadowCursor(cursor,0);assert.equal(cursor.index,1);
 assert.equal(advanceShadowCursor(cursor,0),cursor);
 const locked=setShadowLookup(cursor,true);assert.equal(advanceShadowCursor(locked,1),locked);
 cursor=setShadowLookup(locked,false);assert.equal(cursor.index,1);
 cursor=advanceShadowCursor(cursor,1);assert.equal(cursor.index,2);assert.equal(writes,0);
 const finish=advanceShadowCursor(cursor,2);assert.equal(finish.phase,"finishing");writes++;
 assert.equal(advanceShadowCursor(finish,2),finish);
 cursor=settleShadowPass(finish,true);assert.equal(cursor.phase,"complete");assert.equal(advanceShadowCursor(cursor,2),cursor);assert.equal(writes,1);
 cursor=restartShadowPass(cursor);assert.equal(cursor.index,0);assert.equal(cursor.phase,"ready");
});
test("failed local repeat commit remains at last sentence and can be explicitly retried",()=>{
 let cursor=createShadowCursor(1);cursor=advanceShadowCursor(cursor,0);cursor=settleShadowPass(cursor,false);assert.equal(cursor.index,0);assert.equal(cursor.phase,"ready");assert.equal(advanceShadowCursor(cursor,0).phase,"finishing");
});
test("unlimited replay, explicit cancel, stale speech callbacks, no auto advance; unavailable voice releases UI",()=>{
 let calls=[],stops=0,states=[];const driver={speak:(text,opts)=>{calls.push({text,opts});return true},stop:()=>stops++};
 const speech=createShadowSpeech(driver,s=>states.push(s));
 speech.replay("日本語です。",1);speech.replay("日本語です。",0.75);assert.equal(calls.length,2);assert.equal(calls[1].opts.rate,0.75);
 calls[0].opts.onEnd();assert.equal(states.at(-1),"playing");calls[1].opts.onEnd();assert.equal(states.at(-1),"idle");
 speech.replay("日本語です。",1);speech.stop();calls[2].opts.onEnd();assert.equal(states.at(-1),"idle");
 const unavailable=createShadowSpeech({speak:()=>false,stop:()=>{}},s=>states.push(s));unavailable.replay("文。",1);assert.equal(states.at(-1),"unavailable");
 assert.ok(stops>=3);
});
test("entry wiring uses exact synced repeat, existing lookup and pending list only, explicit manual controls",()=>{
 const drill=readFileSync(new URL("../src/components/ReadingAloudDrill.tsx",import.meta.url),"utf8");
 const mode=readFileSync(new URL("../src/components/ReadAloudShadowing.tsx",import.meta.url),"utf8");
 assert.ok(drill.includes('return mutate({kind:"repeat",id:p.id,epoch:p.epoch});'));
 assert.ok(drill.includes('JSON.stringify([userId,p.id,p.epoch])===expected'));
 assert.equal((drill.match(/authedFetch\("\/api\/reader\/generate"/g)||[]).length,1);
 assert.ok(mode.includes('mining.loadWordStatus(session.passage.text,{strict:true'));
 assert.ok(mode.includes('queuePendingWords(userId,[word],()=>live(scope,gen))'));
 assert.ok(mode.includes('getStatus={statusReady?mining.getVerifiedWordStatus:undefined}'));
 assert.ok(mode.includes('speech.stop();closeLookup();commit(setShadowLookup(cursorRef.current,false))'));
 assert.ok(mode.includes('advanceShadowCursor(current,expectedIndex)'));
 assert.doesNotMatch(mode,/playTTS|primeTtsEligibility|loadNewWords|processWords|addSelectedNewWords|MediaRecorder|getUserMedia/);
});
