import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";
const source=path=>readFileSync(new URL("../src/lib/"+path+".ts",import.meta.url),"utf8");
const moduleUrl=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const model=moduleUrl(stripTypeScriptTypes(source("studyGradeBatchModel")));
const reference=moduleUrl(stripTypeScriptTypes(source("studyGradeBatchReference")).replace('"./studyGradeBatchModel"',JSON.stringify(model)));
const {appendGrade,blankGradeOutbox,blankGradeScore,applyGradeDelta,gradeFingerprint,overlayGradeScore,pendingBatch,settleGradeBatch,shouldFlushGrades,acquireGradeLease,settleLeasedGradeBatch}=await import(model);
const {applyReferenceBatch,blankReferenceServer,referenceScore}=await import(reference);
const uuid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const account=uuid(1),other=uuid(2),device=uuid(3),deck=uuid(4),card=uuid(5),membershipEpoch=uuid(6),scoreEpoch=uuid(7);
const time=Date.parse("2026-12-29T03:00:00Z");
const base=blankGradeScore(account,card,scoreEpoch);
const intent=(n,action={kind:"grade",direction:"jp_to_en",passed:true,reflexMs:100})=>({deckId:deck,cardId:card,membershipEpoch,scoreEpoch,reviewedAt:new Date(time+n*1000).toISOString(),action});
function add(state,n,action,baseline=base){return appendGrade(state,intent(n,action),uuid(100+n),baseline);}
test("20 real events remain distinct; exact delta directions/reflex and lost-response replay",()=>{
 let local=blankGradeOutbox(account,device);
 for(let n=0;n<20;n++){local=add(local,n,{kind:"grade",direction:n%2?"en_to_jp":"jp_to_en",passed:n<15,...(n<15?{reflexMs:100+n}:{})}).state;}
 const sent=pendingBatch(local);assert.equal(sent.length,20);assert.equal(new Set(sent.map(e=>e.eventId)).size,20);
 const first=applyReferenceBatch(blankReferenceServer(),account,sent,time+30000,()=>true);
 const lost=applyReferenceBatch(first.state,account,sent,time+30000,()=>true);
 assert.equal(lost.state.reviews.length,20);assert.equal(lost.result.receipts.filter(r=>r.outcome==="duplicate").length,20);
 const score=referenceScore(lost.state,account,card);assert.deepEqual(score.scores.jp_to_en,{pass:8,fail:2,total:10,percent:80});assert.deepEqual(score.scores.en_to_jp,{pass:7,fail:3,total:10,percent:70});assert.equal(score.reflexAttempts,15);
 assert.equal(score.reflexTotalMs,Array.from({length:15},(_,n)=>100+n).reduce((a,b)=>a+b,0));
 local=settleGradeBatch(local,sent,lost.result);assert.equal(local.pending.length,0);assert.equal(local.canonical[card].revision,20);
});
test("two stale devices add both directions to authoritative baseline without overwriting metadata",()=>{
 const left=add(blankGradeOutbox(account,device),1,{kind:"grade",direction:"jp_to_en",passed:true}).event;
 const right=appendGrade(blankGradeOutbox(account,uuid(8)),intent(2,{kind:"grade",direction:"en_to_jp",passed:false}),uuid(999),base).event;
 let server=blankReferenceServer();server.scores[JSON.stringify([account,card])]={...base,is_priority:true,custom:"keep"};
 server=applyReferenceBatch(server,account,[left],time+30000,()=>true).state;
 server=applyReferenceBatch(server,account,[right],time+30000,()=>true).state;
 const score=referenceScore(server,account,card);assert.equal(score.scores.jp_to_en.pass,1);assert.equal(score.scores.en_to_jp.fail,1);assert.equal(score.is_priority,true);assert.equal(score.custom,"keep");assert.equal(server.reviews.length,2);
});
test("Known Seed conditional only, no fake review/reflex/streak; grade after seed still applies",()=>{
 let x=blankGradeOutbox(account,device);x=add(x,1,{kind:"known_seed"}).state;x=add(x,2,{kind:"known_seed"}).state;x=add(x,3,{kind:"grade",direction:"jp_to_en",passed:false}).state;
 const result=applyReferenceBatch(blankReferenceServer(),account,x.pending,time+30000,()=>true);
 assert.deepEqual(result.result.receipts.map(r=>r.outcome),["accepted","already-reviewed","accepted"]);
 assert.equal(result.state.reviews.length,1);const s=referenceScore(result.state,account,card);assert.equal(s.scores.jp_to_en.total,6);assert.equal(s.scores.en_to_jp.total,5);assert.equal(s.reflexAttempts,0);
});
test("lost-response absolute refresh cannot double overlay, append during flight survives exact ACK",()=>{
 let state=blankGradeOutbox(account,device);const a=add(state,1);state=a.state;
 const first=applyReferenceBatch(blankReferenceServer(),account,[a.event],time+30000,()=>true);
 const fresh=referenceScore(first.state,account,card);assert.equal(overlayGradeScore(fresh,state).scores.jp_to_en.pass,1);
 state=add(state,2,undefined,fresh).state;
 assert.equal(overlayGradeScore(fresh,state).scores.jp_to_en.pass,2);
 assert.throws(()=>settleGradeBatch(state,[a.event],{receipts:[],scores:[fresh]}));
 state=settleGradeBatch(state,[a.event],first.result);assert.equal(state.pending.length,1);assert.equal(overlayGradeScore(base,state).scores.jp_to_en.pass,2);
});
test("UUID payload conflict, legacy UUID collision, deleted/reset membership, wrong account fail closed",()=>{
 const {state,event}=add(blankGradeOutbox(account,device),1);
 const accepted=applyReferenceBatch(blankReferenceServer(),account,[event],time+30000,()=>true);
 const mismatch={...event,action:{kind:"grade",direction:"jp_to_en",passed:false}};
 const conflict=applyReferenceBatch(accepted.state,account,[mismatch],time+30000,()=>true);assert.equal(conflict.result.receipts[0].outcome,"conflict");assert.equal(conflict.state.reviews.length,1);
 const legacy={...accepted.state,receipts:{}};assert.equal(applyReferenceBatch(legacy,account,[event],time+30000,()=>true).result.receipts[0].outcome,"conflict");
 const deleted=applyReferenceBatch(blankReferenceServer(),account,[event],time+30000,()=>false);assert.equal(deleted.state.reviews.length,0);assert.equal(settleGradeBatch(state,[event],deleted.result).conflicts.length,1);
 assert.throws(()=>applyReferenceBatch(blankReferenceServer(),other,[event],time+30000,()=>true));
 assert.throws(()=>applyGradeDelta({...base,scoreEpoch:uuid(42)},event));
});
test("legacy historical gap semantics are retained, no silent neighbor rewrite",()=>{
 let state=blankGradeOutbox(account,device);const late=add(state,10);state=late.state;const early=add(state,1);
 let server=applyReferenceBatch(blankReferenceServer(),account,[late.event],time+30000,()=>true).state;
 server=applyReferenceBatch(server,account,[early.event],time+30000,()=>true).state;
 assert.equal(server.reviews[0].previousReviewedAt,null);assert.equal(server.reviews[1].previousReviewedAt,null);
});
test("batch trigger bounds, offline no dispatch, stale lease cannot acknowledge",()=>{
 let state=add(blankGradeOutbox(account,device),1).state;assert.equal(shouldFlushGrades(state,time+5000,true),false);assert.equal(shouldFlushGrades(state,time+17000,true),true);assert.equal(shouldFlushGrades(state,time+999999,false,"exit"),false);assert.equal(shouldFlushGrades(state,time+5000,true,"tenth-pass"),true);
 state=acquireGradeLease(state,uuid(50),time);const same=acquireGradeLease(state,uuid(51),time+1000);assert.equal(same.lease.id,uuid(50));
 state=acquireGradeLease(state,uuid(51),time+31000);const response=applyReferenceBatch(blankReferenceServer(),account,state.pending,time+60000,()=>true).result;
 assert.equal(settleLeasedGradeBatch(state,uuid(50),state.pending,response).pending.length,1);
});
