import test from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";
const nav=readFileSync(new URL("../src/components/BottomNav.tsx",import.meta.url),"utf8");
test("both Quick Actions and background badge call one scoped remaining reader; stale read cannot overwrite",async()=>{
 assert(!nav.includes("readWeakCount("));assert(nav.includes("void refreshWeakBadge(id,day,()=>!cancelled)"));assert(nav.includes("void refreshWeakBadge(id,todaySg,current)"));
 const body=nav.split("const refreshWeakBadge=useCallback(")[1].split(",[getReadAccessToken]);")[0];assert(body);
 const calls=[],deferred=[],weakReadVersion={current:0},weakAccountRef={current:"A"};let badge=null,day="2026-12-29";
 const readWeakRescueProgress=(id,d,token)=>{calls.push({id,d,token});return new Promise(resolve=>deferred.push(resolve))};
 const setWeakBadge=fn=>{badge=fn(badge)};const sgActivityDay=()=>day,getReadAccessToken=async id=>id+"-jwt";
 const cb=Function("weakReadVersion","weakAccountRef","readWeakRescueProgress","setWeakBadge","sgActivityDay","getReadAccessToken","return ("+stripTypeScriptTypes(body)+")")(weakReadVersion,weakAccountRef,readWeakRescueProgress,setWeakBadge,sgActivityDay,getReadAccessToken);
 const first=cb("A",day,()=>true),second=cb("A",day,()=>true);
 deferred[1]({remaining:["c"]});await second;assert.equal(badge.count,1);
 deferred[0]({remaining:["a","b","c"]});await first;assert.equal(badge.count,1);
 const stale=cb("A",day,()=>true);weakAccountRef.current="B";deferred[2]({remaining:[]});await stale;assert.equal(badge.userId,"A");assert.equal(badge.count,1);
 weakAccountRef.current="A";const yesterday=cb("A",day,()=>true);day="2026-12-30";deferred[3]({remaining:[]});await yesterday;assert.equal(badge.day,"2026-12-29");
 let active=true;const close=cb("A",day,()=>active);active=false;deferred[4]({remaining:[]});await close;assert.equal(badge.count,1);
 assert.equal(await calls[1].token(),"A-jwt");
});
