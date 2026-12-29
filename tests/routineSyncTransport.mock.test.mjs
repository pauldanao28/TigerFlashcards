import test from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";
const src=name=>readFileSync(new URL("../src/lib/"+name+".ts",import.meta.url),"utf8");
const url=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const mod=(name,imports={})=>url(stripTypeScriptTypes(src(name)).replace(/(["'])\.\/([^"']+)\1/g,(all,q,path)=>imports[path]?JSON.stringify(imports[path]):all));
const active=mod("routineActiveTime"),model=mod("routineSyncModel",{routineActiveTime:active}),critical=mod("cardsCriticalRead"),
 coordinator=mod("routineSyncCoordinator",{routineActiveTime:active,routineSyncModel:model});
const {routineDay}=await import(active),{blankDay,blankSettings}=await import(model),{createRoutineSyncCoordinator}=await import(coordinator);
let mode="normal",requests=[],server=null,lateResolve=null;
const makeResponse=(action,payload)=>{
 if(action==="insert"&&server)return {data:null,error:{code:"23505"}};
 if(action==="insert"||action==="update"){server={revision:payload.revision,sessions:payload.sessions};return {data:server,error:null};}
 return {data:server,error:null};
};
globalThis.routineMockClient=accessToken=>({from(table){
 let action="read",payload,signal,filters=[];
 const query={select(){return query},eq(k,v){filters.push([k,v]);return query},insert(p){action="insert";payload=p;return query},update(p){action="update";payload=p;return query},abortSignal(s){signal=s;return query},async maybeSingle(){
  const jwt=await accessToken();requests.push({table,action,signal,jwt,filters});
  const result=makeResponse(action,payload);
  if(mode==="hang"){mode="normal";return new Promise(resolve=>{lateResolve=()=>resolve(result)})}
  return result;
 }};
 return query;
}});
const db=url("export const createScopedReadClient=globalThis.routineMockClient");
const {createRoutineSyncTransport}=await import(mod("routineSyncSupabase",{supabase:db,cardsCriticalRead:critical,routineSyncModel:model,routineSyncCoordinator:coordinator}));
const now=Date.now(),day=routineDay(now),start=Math.max(Date.parse(day+"T00:00:00+08:00"),now-60_000),row={id:"00000000-0000-4000-8000-000000000001",skill:"reading",started:start,intervals:[{start,end:Math.min(now,start+1000)}]};
const pause=()=>new Promise(resolve=>setImmediate(resolve));
test("hung write settles bounded flight, exact pending retained, CAS read settles lost response, late ACK inert",async()=>{
 requests=[];mode="hang";server=null;lateResolve=null;
 const lifetime=new AbortController(),api=createRoutineSyncTransport("A",async()=>"A-token",()=>true,lifetime.signal,20);
 const days=new Map([[day,{...blankDay("A",day),checkedAt:now,pending:[row]}]]);let settings={...blankSettings("A"),checkedAt:now,legacyChecked:true},status="";
 const local={day:async(d,fn)=>{const next=fn(days.get(d)??blankDay("A",d));days.set(d,next);return next},days:async()=>[...days.values()],settings:async fn=>{settings=fn(settings);return settings}};
 const c=createRoutineSyncCoordinator({account:"A",api,local,now:()=>now,id:()=>"settings1",online:()=>true,isCurrent:()=>true,onDay(){},onSettings(){},onStatus:s=>status=s});
 await c.refresh(true,false);
 assert.equal(status,"error");assert.equal(days.get(day).pending.length,1);assert.equal(requests[0].signal.aborted,true);assert.equal(server.revision,1);
 await c.refresh(true,false);assert.equal(days.get(day).pending.length,0);assert.equal(days.get(day).confirmed.revision,1);assert.equal(status,"synced");
 const settled=days.get(day);lateResolve();await pause();assert.equal(days.get(day),settled);
 assert.deepEqual(requests.map(r=>r.action),["insert","insert","read"]);assert(requests.every(r=>r.jwt==="A-token"));
});
test("hung auth setup is bounded; expired token resolution cannot send; account abort settles hung read/write",async()=>{
 requests=[];server=null;mode="normal";
 let release;const gate=new Promise(r=>{release=r});const lifetime=new AbortController();
 const api=createRoutineSyncTransport("A",()=>gate,()=>true,lifetime.signal,20);
 await assert.rejects(api.readDay(day),/timed out or was cancelled/);
 release("late-A");await pause();assert.equal(requests.length,0);
 const account=new AbortController(),second=createRoutineSyncTransport("A",async()=>"A-token",()=>!account.signal.aborted,account.signal,1_000);
 mode="hang";const read=second.readSettings();while(!requests.length)await pause();account.abort();
 await assert.rejects(read,/timed out or was cancelled/);assert(requests[0].signal.aborted);lateResolve();await pause();
 await assert.rejects(second.writeSettings(null,{vocabulary:1,grammar:1,reading:1,listening:1,speaking:1}),/Account changed/);
 assert.equal(requests.length,1);
});
test("every settings operation also has its own deadline; next operation can proceed",async()=>{
 requests=[];server=null;mode="hang";const lifetime=new AbortController(),api=createRoutineSyncTransport("A",async()=>"A-token",()=>true,lifetime.signal,20);
 await assert.rejects(api.writeSettings(null,{vocabulary:2,grammar:2,reading:2,listening:2,speaking:2}),/timed out or was cancelled/);
 assert(requests[0].signal.aborted);lateResolve();await pause();server=null;
 assert.equal(await api.readSettings(),null);assert.equal(requests.length,2);
});
