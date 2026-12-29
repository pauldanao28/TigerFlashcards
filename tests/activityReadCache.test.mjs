import test from "node:test";
import assert from "node:assert/strict";
import {createActivityReadCache,activityKey,createMutationCoalescer} from "../src/lib/activityReadCache.ts";
test("route/focus/open share one successful read while TTL remains valid",async()=>{
 let now=0,calls=0;const c=createActivityReadCache(()=>now),load=async()=>++calls,k=activityKey("a","day");
 const values=await Promise.all([c.read(k,1000,load),c.read(k,1000,load),c.read(k,1000,load)]);
 assert.deepEqual(values,[1,1,1]);now=500;assert.equal(await c.read(k,1000,load),1);assert.equal(calls,1);
 now=1000;assert.equal(await c.read(k,1000,load),2);
});
test("mutation during in-flight read rejects stale result and rejoins exact key, other account unaffected",async()=>{
 let release,calls=0;const c=createActivityReadCache(),a=activityKey("a","day"),b=activityKey("b","day");
 const old=c.read(a,10000,async()=>{if(++calls===1){await new Promise(resolve=>release=resolve);return 0;}return 1;});
 const other=await c.read(b,10000,async()=>9);assert.equal(other,9);
 c.invalidate(a);const joined=c.read(a,10000,async()=>99);release();assert.equal(await old,1);assert.equal(await joined,1);assert.equal(calls,2);
 assert.equal(await c.read(b,10000,async()=>99),9);
});
test("new Singapore day and forced manual read cannot reuse old values; failure not cached",async()=>{
 const c=createActivityReadCache(),a=activityKey("a","old"),b=activityKey("a","new");
 assert.equal(await c.read(a,10000,async()=>5),5);assert.equal(await c.read(b,10000,async()=>0),0);
 assert.equal(await c.read(a,10000,async()=>6,true),6);
 c.invalidate(a);await assert.rejects(c.read(a,10000,async()=>{throw Error("offline")}));
 assert.equal(await c.read(a,10000,async()=>7),7);
});
test("bursts produce one delayed refresh; cleanup cancels pending work",async()=>{
 let count=0;const c=createMutationCoalescer(()=>count++,10,20);
 for(let i=0;i<20;i++)c.schedule();await new Promise(r=>setTimeout(r,30));assert.equal(count,1);
 c.schedule();c.cancel();await new Promise(r=>setTimeout(r,30));assert.equal(count,1);
});
