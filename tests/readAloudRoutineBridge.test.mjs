import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
const library=new URL("../src/lib/",import.meta.url).href;
// App bundler resolves extensionless TS imports; reproduce only that local
// resolution for the exact source under Node, without changing app modules.
registerHooks({resolve(spec,ctx,next){
 if(ctx.parentURL?.startsWith(library)&&spec.startsWith(".")&&!/\.[a-z]+$/i.test(spec))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const {emptySyncState,passageId,replaySyncIntents,observe}=await import("../src/lib/readAloudSyncState.ts");
const {appendCountedReadAloudIntent,acknowledgeOutbox,removeTransferredReadAloudReceipts,optimisticSyncView}=await import("../src/lib/readAloudSyncOutbox.ts");
const {transferReadAloudRoutineReceipts}=await import("../src/lib/readAloudRoutineBridge.ts");
const {countDay,countReceiptKey}=await import("../src/lib/routineCountModel.ts");
const {createReadAloudCoordinator}=await import("../src/lib/readAloudSyncCoordinator.ts");
const epoch="00000000-0000-4000-8000-000000000001",a="00000000-0000-4000-8000-000000000002",b="00000000-0000-4000-8000-000000000003";
const passage={text:"日本語",meaning:"Japanese",vocabulary:[{word:"日本語",reading:"にほんご",meaning:"Japanese"}],questions:[{question:"何語？",answer:"日本語"}]};
const day="2026-01-01",day2="2026-01-02";
async function fixture(device=a,userId="account-a",understood=true){
 const id=await passageId(passage),state={...emptySyncState(),active:id,passages:{[id]:{epoch,level:"N4",minutes:2,target:5,completed:0,understood,passage,label:"test"}}};
 return {id,state,box:{userId,device,nextSeq:1,confirmed:{revision:1,state},pending:[],legacyQueued:true,legacyAcknowledged:true}};
}
test("atomic accepted practice and receipt, same local ordinal stale rejection, old intent compatibility",async()=>{
 const {id,state,box}=await fixture(a,"account-a",false);
 const understand={kind:"understood",id,epoch};
 const understood=appendCountedReadAloudIntent(box,understand,day);
 assert.equal(understood.pending.length,1);assert.deepEqual(understood.routineReceipts,[{source:"read_aloud_understood",unit_id:id,study_date:day}]);
 assert.equal(appendCountedReadAloudIntent(understood,understand,day2),understood);
 const repeat={kind:"repeat",id,epoch,ordinal:1};
 const done=appendCountedReadAloudIntent(understood,repeat,day);
 assert.equal(appendCountedReadAloudIntent(done,repeat,day2),done);
 assert.equal(observe(optimisticSyncView(done,emptySyncState()).state).completed,1);
 assert.equal(done.routineReceipts.length,2);
 assert.equal(appendCountedReadAloudIntent(done,{...repeat,ordinal:3},day),done);
 const accepted=optimisticSyncView(done,emptySyncState());
 const ack=acknowledgeOutbox(done,{revision:2,state:accepted.state});
 assert.equal(ack.pending.length,0);assert.deepEqual(ack.routineReceipts,done.routineReceipts);
 const legacy=replaySyncIntents(accepted.state,[{device:a,seq:3,intent:{kind:"repeat",id,epoch}}],2);
 assert.equal(observe(legacy.state).completed,2);
 assert.equal(observe(state).completed,0);
});
test("two devices same ordinal replay advances practice once, stable receipt across dates",async()=>{
 const x=await fixture(a),y=await fixture(b,"account-a");const repeat={kind:"repeat",id:x.id,epoch,ordinal:1};
 const first=appendCountedReadAloudIntent(x.box,repeat,day),second=appendCountedReadAloudIntent(y.box,repeat,day2);
 const left=replaySyncIntents(x.state,first.pending,1),merged=replaySyncIntents(left.state,second.pending,2);
 assert.equal(merged.conflict,null);assert.equal(merged.accepted,1);assert.equal(observe(merged.state).completed,1);
 assert.equal(merged.state.ackThrough[a],1);assert.equal(merged.state.ackThrough[b],1);
 assert.equal(countReceiptKey(first.routineReceipts[0]),countReceiptKey(second.routineReceipts[0]));
 assert.equal(first.routineReceipts[0].study_date,day);assert.equal(second.routineReceipts[0].study_date,day2);
 const next=replaySyncIntents(merged.state,[{device:b,seq:2,intent:{...repeat,ordinal:2}}],3);
 assert.equal(observe(next.state).completed,2);
 const gap=replaySyncIntents(next.state,[{device:b,seq:3,intent:{...repeat,ordinal:4}}],4);
 assert.match(gap.conflict,/progress changed/);assert.equal(observe(gap.state).completed,2);
});
test("retry after crash during bridge removal preserves original observed day, no duplicate destination, account change leaves source",async()=>{
 const {id,box}=await fixture();let source=appendCountedReadAloudIntent(box,{kind:"repeat",id,epoch,ordinal:1},day);
 const durable=new Map();let current=true,removeFails=true,writes=0;
 const bridge={isCurrent:()=>current,read:async()=>source.routineReceipts??[],record:async r=>{writes++;const key=countReceiptKey(r);if(durable.has(key))return false;durable.set(key,r);return true},remove:async receipts=>{if(removeFails)throw Error("crash");source=removeTransferredReadAloudReceipts(source,receipts)}};
 await assert.rejects(transferReadAloudRoutineReceipts(bridge),/crash/);assert.equal(durable.size,1);assert.equal(source.routineReceipts.length,1);
 removeFails=false;await transferReadAloudRoutineReceipts(bridge);
 assert.equal(source.routineReceipts.length,0);assert.equal(durable.size,1);assert.equal(writes,2);
 source=appendCountedReadAloudIntent(source,{kind:"repeat",id,epoch,ordinal:2},day2);
 const accountSwitch={...bridge,record:async r=>{const stored=await bridge.record(r);current=false;return stored}};
 await transferReadAloudRoutineReceipts(accountSwitch);
 assert.equal(source.routineReceipts.length,1);assert.equal(durable.size,2);
 current=true;await transferReadAloudRoutineReceipts(bridge);assert.equal(source.routineReceipts.length,0);assert.equal(durable.size,2);
 // Another receipt with the same identity but a different date is not removed by a stale bridge acknowledgement.
 const original=appendCountedReadAloudIntent(box,{kind:"repeat",id,epoch,ordinal:1},day2);
 assert.equal(removeTransferredReadAloudReceipts(original,[{...original.routineReceipts[0],study_date:day}]),original);
});
test("serialized coordinator mutation uses accepted durable transaction and refuses duplicate ordinal",async()=>{
 const {id,box}=await fixture();let local=box,lane=Promise.resolve(),live=true;
 const transaction=change=>{const run=lane.then(()=>{local=structuredClone(change(local));return local});lane=run.then(()=>{},()=>{});return run};
 const c=createReadAloudCoordinator({userId:"account-a",local:transaction,isCurrent:()=>live,online:()=>false,onState:()=>{},api:{read:async()=>{throw Error("offline")},update:async()=>{throw Error("offline")},insert:async()=>{throw Error("offline")}}});
 const repeat={kind:"repeat",id,epoch,ordinal:1};
 assert.deepEqual(await Promise.all([c.mutate(repeat,false,day),c.mutate(repeat,false,day)]),[true,false]);
 assert.equal(local.pending.length,1);assert.equal(local.routineReceipts.length,1);
 live=false;await assert.rejects(c.mutate({...repeat,ordinal:2},false,countDay()),/Account changed/);
 assert.equal(local.routineReceipts.length,1);c.close();
});
