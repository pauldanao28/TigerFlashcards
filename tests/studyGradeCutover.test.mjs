import test from 'node:test';
import assert from 'node:assert/strict';
import {captureLegacyQueues,bothLegacyQueuesEmpty,legacyBackup,createCutoverReference} from '../src/lib/studyGradeCutoverModel.ts';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const A=id(1),B=id(2),epoch=id(3),device='one',other='two';
const scoreKey='flashkado_offline_score_queue_'+A,reviewKey='flashkado_review_event_queue_'+A,when='2026-12-29T15:00:00.000Z';
const scoreRaw=' [ {"id":"legacy-local", "payload":{"user_id":"'+A+'","card_id":"'+id(4)+'","scores_json":{"jp_to_en":{"pass":7}},"updated_at":"'+when+'"}} ] ';
const reviewRaw=JSON.stringify([{id:id(5),cardId:id(4),direction:'jp_to_en',passed:true,reviewedAt:when}]);
const read=(values={})=>({getItem:key=>Object.hasOwn(values,key)?values[key]:null});
const empty=(account=A,dev=device)=>captureLegacyQueues(read(),account,dev);
const proof=(rev,dev=device,account=A)=>({account,deviceId:dev,legacyRevision:rev,backupId:'backup-'+dev,scoreProofId:'score-'+dev,reviewProofId:'review-'+dev,after:empty(account,dev),oldWritersStopped:true,noInFlight:true});
const request=(rev,overrides={})=>({account:A,epoch,legacyRevision:rev,boundaryRevision:'exact-reviewed-boundary',proofId:'owner-reviewed-drain',knownDevices:[device,other],inventoryVerified:true,proofs:[proof(rev),proof(rev,other)],...overrides});
test('Exact independent legacy keys, raw backup, malformed/unreadable queue fail closed and no account leakage',()=>{
 const storage=read({[scoreKey]:scoreRaw,[reviewKey]:reviewRaw,['flashkado_offline_score_queue_'+B]:'[]'});
 const snapshot=captureLegacyQueues(storage,A,device);
 assert.equal(snapshot.score.status,'pending');assert.equal(snapshot.review.status,'pending');assert.equal(snapshot.score.count,1);assert.equal(snapshot.review.count,1);
 assert.deepEqual(legacyBackup(snapshot,when),{account:A,deviceId:device,capturedAt:when,score:{key:scoreKey,raw:scoreRaw},review:{key:reviewKey,raw:reviewRaw}});
 assert.equal(bothLegacyQueuesEmpty(captureLegacyQueues(storage,B,device)),true);
 const broken=captureLegacyQueues(read({[scoreKey]:'{malformed',[reviewKey]:'[]'}),A,device);
 assert.equal(broken.score.status,'invalid');assert.equal(bothLegacyQueuesEmpty(broken),false);assert.equal(legacyBackup(broken,when).score.raw,'{malformed');
 const blocked=captureLegacyQueues({getItem:key=>{if(key===reviewKey)throw Error('blocked');return '[]';}},A,device);
 assert.equal(blocked.review.status,'unavailable');assert.equal(bothLegacyQueuesEmpty(blocked),false);assert.throws(()=>legacyBackup(blocked,when),/unreadable/);
 const wrong=captureLegacyQueues(read({[scoreKey]:scoreRaw.replace(A,B)}),A,device);assert.equal(wrong.score.status,'invalid');
});
test('Freeze needs verified complete device inventory, proof for both queues/current revision and no unresolved local data',async()=>{
 const ref=createCutoverReference();await ref.prepare(A,epoch);
 await assert.rejects(ref.freeze(request(0,{inventoryVerified:false}),()=>true),/inventory/);
 await assert.rejects(ref.freeze(request(0,{proofs:[proof(0)]}),()=>true),/each exact/);
 await assert.rejects(ref.freeze(request(0,{proofs:[proof(0),{...proof(0,other),reviewProofId:''}]}),()=>true),/not reconciled/);
 await assert.rejects(ref.freeze(request(0,{proofs:[proof(0),{...proof(0,other),after:captureLegacyQueues(read({[reviewKey]:reviewRaw}),A,other)}]}),()=>true),/not reconciled/);
 await assert.rejects(ref.freeze(request(0,{proofs:[proof(0),{...proof(0,other),noInFlight:false}]}),()=>true),/not reconciled/);
 await assert.rejects(ref.freeze(request(0),()=>false),/not reconciled/);
 assert.equal(ref.inspect(A).mode,'legacy');
 await ref.freeze(request(0),()=>true);assert.equal(ref.inspect(A).mode,'frozen');
 await assert.rejects(ref.activate(A,epoch,'wrong','exact-reviewed-boundary',()=>true),/Exact frozen/);
 await assert.rejects(ref.activate(A,epoch,'owner-reviewed-drain','exact-reviewed-boundary',()=>false),/authorization/);
});
test('Old in-flight writer before freeze invalidates prior proof; both legacy RPCs and score/membership paths denied after held boundary, other account independent',async()=>{
 const ref=createCutoverReference();await ref.prepare(A,epoch);await ref.prepare(B,id(6));
 let release,entered;const started=new Promise(r=>entered=r),held=new Promise(r=>release=r);
 let writes=0;
 const old=ref.legacyWrite(A,A,'score-dml',async()=>{entered();await held;writes++;});
 await started;
 const freeze=ref.freeze(request(0),()=>true);
 const otherAccount=ref.legacyWrite(B,B,'review-rpc',()=>{writes++;});await otherAccount;
 assert.equal(ref.inspect(B).legacyRevision,1);
 release();await old;await assert.rejects(freeze,/Legacy gate changed/);
 assert.equal(ref.inspect(A).legacyRevision,1);assert.equal(ref.inspect(A).mode,'legacy');
 // A half of an unpaired split review/score action is not proof of drain.
 await assert.rejects(ref.freeze(request(1,{proofs:[proof(1),{...proof(1,other),after:captureLegacyQueues(read({[reviewKey]:reviewRaw}),A,other)}]}),()=>true),/not reconciled/);
 await ref.freeze(request(1),()=>true);
 for(const operation of ['score-dml','review-rpc','queued-review-rpc','membership-dml','privileged'])await assert.rejects(ref.legacyWrite(A,A,operation,()=>{writes++;}),/held/);
 await assert.rejects(ref.legacyWrite(B,A,'score-dml',()=>{writes++;}),/Cross-account/);
 assert.equal(writes,2);assert.equal(ref.inspect(A).legacyRevision,1);
 const late=captureLegacyQueues(read({[scoreKey]:scoreRaw,[reviewKey]:reviewRaw}),A,'late-old-device');
 assert.equal(bothLegacyQueuesEmpty(late),false);assert.equal(legacyBackup(late,when).review.raw,reviewRaw); // retain; never convert/replay
});
test('New batch replay after lost response is idempotent under gate; account switch and rollback pause never allow old writes',async()=>{
 const ref=createCutoverReference();await ref.prepare(A,epoch);await ref.prepare(B,id(6));await ref.freeze(request(0),()=>true);
 await assert.rejects(ref.batchWrite(A,A,epoch,()=>{}),/disabled/);
 await ref.activate(A,epoch,'owner-reviewed-drain','exact-reviewed-boundary',()=>true);
 // Synthetic exact UUID receipt, existing reference/SQL has separate verified
 // score semantics. Never infer a delta from the legacy snapshot.
 let passes=8,history=5;const receipts=new Map();
 const apply=(event,payload)=>ref.batchWrite(A,A,epoch,()=>{if(receipts.has(event)){if(receipts.get(event)!==payload)throw Error('UUID payload changed');return 'duplicate';}passes++;history++;receipts.set(event,payload);return 'accepted';});
 const event=id(11);await apply(event,'same-grade'); // simulate lost response
 assert.equal(await apply(event,'same-grade'),'duplicate');assert.equal(passes,9);assert.equal(history,6);
 await assert.rejects(apply(event,'different-grade'),/UUID payload changed/);
 await assert.rejects(ref.batchWrite(B,A,epoch,()=>{passes++;}),/disabled/);
 await assert.rejects(ref.batchWrite(A,A,id(99),()=>{passes++;}),/disabled/);
 await ref.pause(A,epoch);await assert.rejects(apply(id(12),'new-pending'),/disabled/);
 await assert.rejects(ref.legacyWrite(A,A,'queued-review-rpc',()=>{history++;}),/held/);
 await assert.rejects(ref.resume(A,id(99),()=>true),/Exact approved/);
 await ref.resume(A,epoch,()=>true);assert.equal(await apply(event,'same-grade'),'duplicate');assert.equal(await apply(id(12),'new-pending'),'accepted');
 assert.equal(passes,10);assert.equal(history,7);assert.equal(receipts.size,2);
});
