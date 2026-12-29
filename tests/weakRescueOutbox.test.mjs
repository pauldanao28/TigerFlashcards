import test from "node:test";import assert from "node:assert/strict";
import {createWeakRescueOutbox,createWeakRescueFlush} from "../src/lib/weakRescueOutbox.ts";
function storage(){const map=new Map;return {get length(){return map.size},key(i){return [...map.keys()][i]??null},getItem(k){return map.get(k)??null},setItem(k,v){map.set(k,v)},removeItem(k){map.delete(k)}};}
const round=(id)=>({round_id:id,study_date:"2026-12-29",completed_card_ids:["card"],wrong_pairs:[]});
test("two tabs append without overwrite, account isolation, reopen and conflicting ACK retained",async()=>{
 const store=storage(),a=createWeakRescueOutbox(store,"a"),tab=createWeakRescueOutbox(store,"a"),b=createWeakRescueOutbox(store,"b");
 a.save(round("r1"));tab.save(round("r2"));b.save(round("r3"));assert.equal(a.list().length,2);assert.equal(b.list().length,1);
 assert.throws(()=>tab.save({...round("r1"),completed_card_ids:[]}));
 const flush=createWeakRescueFlush(a,{writeAndRead:async rows=>[rows[0],{...rows[1],completed_card_ids:[]}]},()=>true,()=>true);
 assert.equal(await flush(),1);assert.equal(createWeakRescueOutbox(store,"a").list()[0].round_id,"r2");
});
test("account generation changes mid ACK retain rows; offline makes no write",async()=>{
 const a=createWeakRescueOutbox(storage(),"a");a.save(round("r1"));let live=true,online=false,writes=0;
 const flush=createWeakRescueFlush(a,{writeAndRead:async rows=>{writes++;live=false;return rows;}},()=>live,()=>online);
 assert.equal(await flush(),0);assert.equal(writes,0);online=true;assert.equal(await flush(),0);assert.equal(writes,1);assert.equal(a.list().length,1);
});
