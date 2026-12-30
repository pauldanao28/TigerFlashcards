import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStudyHistoryCache } from "../src/lib/studyHistoryCache.ts";
const scope=(cardId="card1",account="a",direction="jp_to_en")=>({account,cardId,direction});
const uuid=n=>("00000000-0000-4000-8000-"+String(n).padStart(12,"0"));
const remote=(n,passed=true,ts="2026-12-30T01:00:00.000Z")=>({id:n,client_event_id:uuid(n),reviewed_at:ts,passed});
const queued=(n,cardId="card1",direction="jp_to_en",passed=false,ts="2026-12-30T01:01:00.000Z")=>({id:uuid(n),cardId,direction,passed,reviewedAt:ts});
const memory=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),m}};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise}};
test("50 transitions among 10 cards => 10 cold SELECTs, TTL and forced refresh",async()=>{
 let now=1000,calls=0;const c=createStudyHistoryCache(undefined,()=>now);c.activate("a");
 const load=async()=>{calls++;return [remote(1)]};
 for(let i=0;i<50;i++){await c.read(scope("card"+(i%10)),load,()=>true);now+=10;}
 assert.equal(calls,10);
 await c.read(scope("card0"),load,()=>true,true);assert.equal(calls,11);
 now+=60001;await c.read(scope("card0"),load,()=>true);assert.equal(calls,12);
});
test("same-key flight shared; stale remote response doesn't erase exact local grade; remote ID dedup",async()=>{
 const c=createStudyHistoryCache();c.activate("a");const gate=deferred();let calls=0;
 const load=()=>{calls++;return gate.promise};
 const a=c.read(scope(),load,()=>true),b=c.read(scope(),load,()=>true);
 assert.equal(a,b);assert.equal(calls,1);
 c.observeQueued("a",[queued(2)]);assert.deepEqual(c.peek(scope()),{results:[false],fresh:false,pending:true,freshUntil:null});
 gate.resolve([remote(1)]);assert.deepEqual(await a,{results:[true,false],fresh:false,pending:true,freshUntil:null});
 // An acknowledged event now appears on the server, dedup by actual UUID.
 const result=await c.read(scope(),async()=>[remote(2,false,"2026-12-30T01:01:00.000Z"),remote(1)],()=>true,true);
 assert.deepEqual(result.results,[true,false]);assert.equal(result.fresh,true);assert.equal(result.pending,false);
 c.observeQueued("a",[queued(3)]);
 const conflicting=await c.read(scope(),async()=>[remote(3,true,"2026-12-30T01:01:00.000Z")],()=>true,true);
 assert.deepEqual(conflicting.results,[true,false,false]);
});
test("direction/account isolation, A→B→A rejects original flight, old cache display-only",async()=>{
 const disk=memory(),c=createStudyHistoryCache(()=>disk);c.activate("a");
 const gate=deferred(),old=c.read(scope(),()=>gate.promise,()=>true);
 c.activate("b");assert.equal(c.peek(scope()),null);assert.equal(c.peek(scope("card1","b","en_to_jp")),null);
 c.activate("a");gate.resolve([remote(1)]);assert.equal(await old,null);
 assert.deepEqual(c.peek(scope(),[true,false]),{results:[true,false],fresh:false,pending:false,freshUntil:null});
 c.observeQueued("a",[queued(2)]);assert.deepEqual(c.peek(scope()).results,[false]);
 assert.equal(c.peek(scope("card1","a","en_to_jp")),null);
});
test("offline/hidden no query; cold restore display only, errors retain known events; suspend invalidates TTL",async()=>{
 const disk=memory(),c=createStudyHistoryCache(()=>disk,()=>1000);c.activate("a");let calls=0;
 const f=async()=>{calls++;return [remote(1)]};
 assert.equal(await c.read(scope(),f,()=>false),null);assert.equal(calls,0);
 await c.read(scope(),f,()=>true);c.observeQueued("a",[queued(2)]);
 const reloaded=createStudyHistoryCache(()=>disk,()=>1000);reloaded.activate("a");
 assert.deepEqual(reloaded.peek(scope()).results,[true,false]);
 const error=async()=>{calls++;throw Error("offline")};
 assert.deepEqual((await reloaded.read(scope(),error,()=>true)).results,[true,false]);
 assert.equal(calls,2);await reloaded.read(scope(),f,()=>true);assert.equal(calls,3);
 reloaded.suspend();await reloaded.read(scope(),f,()=>true);assert.equal(calls,4);
});
test("bounded LRU, evicted late response cannot publish, timestamps exact and queue never touched",async()=>{
 const c=createStudyHistoryCache(undefined,()=>1000,2);c.activate("a");
 const g=deferred(),old=c.read(scope("old"),()=>g.promise,()=>true);
 await c.read(scope("1"),async()=>[],()=>true);await c.read(scope("2"),async()=>[],()=>true);
 g.resolve([remote(1)]);assert.equal(await old,null);assert.equal(c.size(),2);
 const q=Object.freeze([Object.freeze(queued(3,"2","jp_to_en",false,"2026-12-30T01:00:00.123456Z"))]);
 c.observeQueued("a",q);assert.equal(q.length,1);
 let v=await c.read(scope("2"),async()=>[remote(2,true,"2026-12-30T01:00:00.123455Z"),remote(1,false,"2026-12-30T01:00:00.123454Z")],()=>true,true);
 assert.deepEqual(v.results,[false,true,false]);
});
test("bad server responses don't turn previously known reviews into false zero",async()=>{
 const c=createStudyHistoryCache(); c.activate("a");await c.read(scope(),async()=>[remote(1)],()=>true);
 for(const rows of [null,[{id:1,passed:true}],[remote(1),remote(1)]]){
    assert.deepEqual((await c.read(scope(),async()=>rows,()=>true,true)).results,[true]);
 }
});
test("actual source SELECT and overlay entry wiring; exact accounts; all writes remain original",()=>{
 const s=readFileSync(new URL("../src/components/StudyView.tsx",import.meta.url),"utf8");
 assert.match(s,/\.select\("id,client_event_id,reviewed_at,passed"\)\.eq\("user_id",scope.account\)\.eq\("card_id",scope.cardId\)/);
 assert.match(s,/\.eq\("direction",scope.direction\)/);
 assert.match(s,/createScopedReadClient\(async\(\)=>/);
 assert.match(s,/historyReadAllowed\(scope.account\)/);
 assert.match(s,/recentCardReviews !== null && recentCardReviews\.account === user\.id && recentCardReviews\.cardId === currentCard\.id/);
 assert.match(s,/const reviewSaved = enqueueReview\(user.id, currentCard.id, mode, isPass\);/);
 assert.ok(s.indexOf("recentReviewCache.current.observeQueued(user.id,readReviewQueue(user.id).filter",s.indexOf("const reviewSaved = enqueueReview"))<s.indexOf("void flushReviewQueue(user.id).then",s.indexOf("const reviewSaved = enqueueReview")));
 assert.match(s,/supabase\.rpc\("increment_daily_review"/);assert.match(s,/supabase\.rpc\("record_daily_struggle"/);assert.match(s,/beginGradeWrite\(scoreScope/);
 assert.match(s,/onClick=\{\(\)=>setRecentReviewVersion\(v=>v\+1\)\}/);
});

test("restored/pending/expired/suspended/failed refresh all known, exact server verification restores Last",async()=>{
 const disk=memory();let now=1000;const c=createStudyHistoryCache(()=>disk,()=>now);c.activate("a");
 const row=[remote(1)];
 const first=await c.read(scope(),async()=>row,()=>true);
 assert.equal(first.fresh,true);assert.equal(first.freshUntil,61000);
 const reloaded=createStudyHistoryCache(()=>disk,()=>now);reloaded.activate("a");
 assert.deepEqual(reloaded.peek(scope()),{results:[true],fresh:false,pending:false,freshUntil:null});
 assert.equal((await reloaded.read(scope(),async()=>row,()=>true)).fresh,true);
 reloaded.observeQueued("a",[queued(2)]);
 assert.deepEqual(reloaded.peek(scope()),{results:[true,false],fresh:false,pending:true,freshUntil:null});
 assert.equal((await reloaded.read(scope(),async()=>[remote(2,false,"2026-12-30T01:01:00.000Z"),remote(1)],()=>true,true)).fresh,true);
 const denied=await reloaded.read(scope(),async()=>{throw Error("unavailable")},()=>true,true);
 assert.deepEqual(denied,{results:[true,false],fresh:false,pending:false,freshUntil:null});
 assert.equal((await reloaded.read(scope(),async()=>row,()=>true)).fresh,true);
 now+=60001;assert.equal(reloaded.peek(scope()).fresh,false);
 await reloaded.read(scope(),async()=>row,()=>true);reloaded.suspend();assert.equal(reloaded.peek(scope()).fresh,false);
});
test("cold failure retains null without false zeros and explicit manual retry may load",async()=>{
 const c=createStudyHistoryCache();c.activate("a");
 assert.equal(await c.read(scope(),async()=>{throw Error("cold failure")},()=>true),null);
 assert.equal((await c.read(scope(),async()=>[remote(1)],()=>true,true)).fresh,true);
});
test("source renders explicit cold Retry under current scope, label expiry is UI-only",()=>{
 const s=readFileSync(new URL("../src/components/StudyView.tsx",import.meta.url),"utf8");
 assert.match(s,/user\?\.id && historyScopeRef\.current !== null && historyScopeRef\.current\.account === user\.id/);
 assert.match(s,/historyScopeRef\.current\.cardId === currentCard\.id && historyScopeRef\.current\.direction === currentReviewDirection/);
 assert.match(s,/recentCardReviews\.direction === currentReviewDirection/);
 assert.match(s,/Retry history<\/button>/);
 assert.match(s,/recentCardReviews\.fresh\?"Last 10 confirmed reviews":"Known recent reviews"/);
 assert.match(s,/cache\.suspend\(\);publish\(cache\.peek\(scope\)\)/);
 const timer=s.slice(s.indexOf("// One UI-only expiry alarm"),s.indexOf("const [streak,"));
 assert.match(timer,/window\.setTimeout/);assert.doesNotMatch(timer,/\.read\(|refresh\(/);
 assert.match(timer,/historyScopeCurrent\(scope\)/);
});
