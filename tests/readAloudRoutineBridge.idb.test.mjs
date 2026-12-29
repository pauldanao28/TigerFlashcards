import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import {registerHooks} from "node:module";
const library=new URL("../src/lib/",import.meta.url).href;
registerHooks({resolve(spec,ctx,next){if(ctx.parentURL?.startsWith(library)&&spec.startsWith(".")&&!/\.[a-z]+$/i.test(spec))return next(spec+".ts",ctx);return next(spec,ctx)}});
const {emptySyncState,passageId,observe}=await import("../src/lib/readAloudSyncState.ts");
const {mutateOutbox,readReadAloudRoutineReceipts,appendCountedReadAloudIntent,removeTransferredReadAloudReceipts,optimisticSyncView}=await import("../src/lib/readAloudSyncOutbox.ts");
const {countIdb}=await import("../src/lib/routineCountIdb.ts");
const {transferReadAloudRoutineReceipts}=await import("../src/lib/readAloudRoutineBridge.ts");
const {countDay,countReceiptKey}=await import("../src/lib/routineCountModel.ts");

test("real IDB transaction API: same-origin tabs serialize, crash-safe transfer, account boundary",async()=>{
 const userId="fixture-A",other="fixture-B",epoch="00000000-0000-4000-8000-000000000001",day=countDay();
 const passage={text:"日本語",meaning:"Japanese",vocabulary:[{word:"日本語",reading:"にほんご",meaning:"Japanese"}],questions:[{question:"何語？",answer:"日本語"}]};
 const id=await passageId(passage),state={...emptySyncState(),active:id,passages:{[id]:{epoch,level:"N4",minutes:2,target:5,completed:0,understood:true,passage,label:"test"}}};
 await mutateOutbox(userId,x=>({...x,confirmed:{revision:1,state},legacyQueued:true,legacyAcknowledged:true}));
 const repeat={kind:"repeat",id,epoch,ordinal:1};
 await Promise.all([mutateOutbox(userId,x=>appendCountedReadAloudIntent(x,repeat,day)),mutateOutbox(userId,x=>appendCountedReadAloudIntent(x,repeat,day))]);
 const persisted=await mutateOutbox(userId,x=>x);assert.equal(persisted.pending.length,1);
 assert.equal(observe(optimisticSyncView(persisted,emptySyncState()).state).completed,1);
 assert.equal((await readReadAloudRoutineReceipts(userId)).length,1);
 assert.deepEqual(await readReadAloudRoutineReceipts(other),[]);
 const store=countIdb(userId),otherStore=countIdb(other);let live=true,failRemove=true;
 const bridge={isCurrent:()=>live,read:()=>readReadAloudRoutineReceipts(userId),record:r=>store.record(r),remove:async rows=>{
  if(failRemove)throw Error("simulated crash after destination transaction");
  await mutateOutbox(userId,x=>removeTransferredReadAloudReceipts(x,rows));
 }};
 await assert.rejects(transferReadAloudRoutineReceipts(bridge),/simulated crash/);
 assert.equal((await store.pending()).length,1);assert.equal((await readReadAloudRoutineReceipts(userId)).length,1);
 failRemove=false;
 await Promise.all([transferReadAloudRoutineReceipts(bridge),transferReadAloudRoutineReceipts(bridge)]);
 assert.equal((await store.pending()).length,1);assert.equal((await readReadAloudRoutineReceipts(userId)).length,0);
 assert.deepEqual(await otherStore.pending(),[]);
 // Auth switches after destination commit leave the source receipt intact.
 await mutateOutbox(userId,x=>appendCountedReadAloudIntent(x,{...repeat,ordinal:2},day));
 await transferReadAloudRoutineReceipts({...bridge,record:async r=>{const added=await store.record(r);live=false;return added}});
 assert.equal((await readReadAloudRoutineReceipts(userId)).length,1);assert.equal((await store.pending()).length,2);
 live=true;await transferReadAloudRoutineReceipts(bridge);
 const rows=await store.pending();assert.equal(rows.length,2);assert.equal(new Set(rows.map(countReceiptKey)).size,2);
 assert.equal((await readReadAloudRoutineReceipts(userId)).length,0);assert.deepEqual(await otherStore.pending(),[]);
});
