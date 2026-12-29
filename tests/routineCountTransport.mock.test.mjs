import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const source=name=>readFileSync(new URL("../src/lib/"+name+".ts",import.meta.url),"utf8");
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const model=url(stripTypeScriptTypes(source("routineCountModel"))),critical=url(stripTypeScriptTypes(source("cardsCriticalRead")));
const backend=url("export const supabase=globalThis.countMock;export const createScopedReadClient=globalThis.scopedCountMock");
const code=stripTypeScriptTypes(source("routineCountTransport")).replace('"./supabase"',JSON.stringify(backend)).replace('"./cardsCriticalRead"',JSON.stringify(critical)).replace('"./routineCountModel"',JSON.stringify(model));
let account="A",jwtSequence=1,sent=[],sessionGate=null,rpcGate=null,authEvent=null,response=null,targetCalls=[];
const subscriptions=new Set();
const session=()=>account?{user:{id:account},access_token:account+"-"+jwtSequence,expires_at:Math.floor(Date.now()/1000)+3600}:null;
const change=(next,kind="SIGNED_IN")=>{account=next;for(const cb of subscriptions)cb(kind,session())};
globalThis.countMock={auth:{onAuthStateChange(cb){subscriptions.add(cb);if(authEvent)cb(...authEvent);return {data:{subscription:{unsubscribe(){subscriptions.delete(cb)}}}}},async getSession(){if(sessionGate)await sessionGate;return {data:{session:session()},error:null}}},rpc(){throw Error("Unscoped RPC prohibited")}};
globalThis.scopedCountMock=token=>({rpc(name,args){return {async abortSignal(signal){const jwt=await token();sent.push({jwt,name,args,signal});if(rpcGate)await rpcGate;return {data:response,error:null}}}},from(table){
 const call={table,filters:[]};targetCalls.push(call);
 const query={insert(v){call.action="insert";call.values=v;return query},update(v){call.action="update";call.values=v;return query},eq(k,v){call.filters.push([k,v]);return query},select(v){call.fields=v;return query},abortSignal(signal){call.signal=signal;return {async maybeSingle(){call.jwt=await token();return {data:response,error:null}}}}};
 return query;
}});
const {createCountLane}=await import(url(code)),{countReceipt,countDay}=await import(model);
const row=countReceipt("read_aloud_repeat","unit",countDay());
const reset=()=>{assert.equal(subscriptions.size,0);account="A";jwtSequence=1;sent=[];sessionGate=null;rpcGate=null;authEvent=null;response=[row];targetCalls=[]};
const defer=()=>{let release;const promise=new Promise(r=>{release=r});return {promise,release}};
const tick=()=>new Promise(r=>setImmediate(r));
test("matching original account JWT and canonical receipt, no request on empty/invalid batch or wrong session",async()=>{
 reset();authEvent=["INITIAL_SESSION",null];const lane=createCountLane("A",()=>true);
 assert.deepEqual(await lane.append([row]),[row]);assert.equal(sent[0].jwt,"A-1");
 await assert.rejects(lane.append([]),/Invalid count batch/);assert.equal(sent.length,1);
 account="B";await assert.rejects(lane.append([row]),/session/);assert.equal(sent.length,1);lane.close();
});
test("A→B→A during an in-flight RPC cannot confirm late response; retry keeps immutable source identity",async()=>{
 reset();const gate=defer();rpcGate=gate.promise;const lane=createCountLane("A",()=>true);
 const flight=lane.append([row]);const rejection=assert.rejects(flight,/cancel|account changed/i);
 while(!sent.length)await tick();
 change("B");change("A");gate.release();await rejection;assert.equal(sent[0].jwt,"A-1");assert.equal(lane.current(),false);lane.close();
 rpcGate=null;jwtSequence=2;const next=createCountLane("A",()=>true);
 assert.deepEqual(await next.append([row]),[row]);assert.equal(sent[1].jwt,"A-2");assert.deepEqual(sent[1].args.p_rows,sent[0].args.p_rows);next.close();
});
test("generation loss during session lookup cannot send; malformed receipt or snapshot cannot ACK",async()=>{
 reset();const gate=defer();sessionGate=gate.promise;let live=true;const lane=createCountLane("A",()=>live);
 const flight=lane.append([row]);const rejected=assert.rejects(flight,/cancel|account changed/i);live=false;gate.release();await rejected;
 assert.equal(sent.length,0);lane.close();sessionGate=null;
 const second=createCountLane("A",()=>true);response=[{...row,source:"utility"}];await assert.rejects(second.append([row]),/Invalid activity completion/);
 response={counts:{vocabulary:1},receipts:[],reviews:[],rescue:[],targets:null};await assert.rejects(second.snapshot(countDay(),[],[],[]),/Invalid count snapshot/);
 second.close();
});

test("explicit goal CAS sends revision and owner filter, cancellation applied before single-row response",async()=>{
 reset();const lane=createCountLane("A",()=>true);
 const values={vocabulary:10,grammar:5,reading:5,listening:5,speaking:3};
 response={...values,revision:1};assert.deepEqual(await lane.saveTargets(values,null),response);
 assert.equal(targetCalls[0].action,"insert");assert.deepEqual(targetCalls[0].values,{...values,user_id:"A",revision:1});
 response={...values,vocabulary:12,revision:2};assert.deepEqual(await lane.saveTargets({...values,vocabulary:12},{...values,revision:1}),response);
 assert.deepEqual(targetCalls[1].filters,[["user_id","A"],["revision",1]]);assert.equal(targetCalls[1].values.revision,2);assert.equal(targetCalls[1].jwt,"A-1");
 response=null;await assert.rejects(lane.saveTargets(values,{...values,revision:1}),/Goals changed/);lane.close();
});
