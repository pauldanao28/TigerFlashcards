import assert from "node:assert/strict";
import {COUNT_TARGETS,countDay,countReceipt,countReceiptKey,countUnique,normalizeTargets,createCountOutbox,watchSectionIdentity} from "../src/lib/routineCountModel.ts";
const store=new Map();const storage={get length(){return store.size},key:i=>[...store.keys()][i]??null,getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
const day=countDay(),yesterday=countDay(Date.now()-86400000);
const a=createCountOutbox(storage,"a"),b=createCountOutbox(storage,"b");
const receipt=countReceipt("grammar_quiz","round-1:q-1",day);
assert.equal(a.record(receipt),true);assert.equal(a.record(receipt),false);assert.equal(b.record(receipt),true);
assert.equal(a.pending().length,1);assert.equal(a.record({...receipt,study_date:yesterday}),false);
assert.equal(a.acknowledge({...receipt,study_date:yesterday}),false);assert.equal(a.pending().length,1);
assert.equal(a.acknowledge(receipt),true);assert.equal(a.pending().length,0);assert.equal(a.day(day).length,1);
assert.equal(b.pending().length,1);
assert.deepEqual(countUnique([receipt,receipt,countReceipt("watch","video:section:0",day)],day),{vocabulary:0,grammar:1,reading:0,listening:1,speaking:0});
assert.deepEqual(normalizeTargets({listening:500,grammar:-1}),{...COUNT_TARGETS,grammar:0,listening:100});
assert.throws(()=>countReceipt("utility","x",day));assert.throws(()=>countReceipt("watch","x","2026-02-30"));
assert.throws(()=>countReceipt("watch","x",countDay(Date.now()+86400000)));
assert.equal(countReceiptKey(receipt),countReceiptKey({...receipt,study_date:yesterday}));
console.log("count-only source, unique identity, owner/day/ACK and target cases passed");

assert.equal(watchSectionIdentity("abcdefghijk",12)?.key,watchSectionIdentity("abcdefghijk",179)?.key);assert.notEqual(watchSectionIdentity("abcdefghijk",179)?.key,watchSectionIdentity("abcdefghijk",180)?.key);assert.equal(watchSectionIdentity("bad",10),null);assert.equal(watchSectionIdentity("abcdefghijk",NaN),null);