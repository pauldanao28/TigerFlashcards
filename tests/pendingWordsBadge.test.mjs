import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createPendingWordsFence,updatePendingBadge} from "../src/lib/pendingWordsBadge.ts";
const nav=readFileSync(new URL("../src/components/BottomNav.tsx",import.meta.url),"utf8");
const sheet=readFileSync(new URL("../src/components/AddWordsSheet.tsx",import.meta.url),"utf8");
test("actual BottomNav callback stays stable across 20 renders, same-value reports bail out, prior account callback is revoked",()=>{
 const actual=nav.slice(nav.indexOf("const setPendingWordsCount=useCallback"),nav.indexOf("  // Preload the three primary routes")).replace("(count:number)","(count)");
 const render=new Function("useCallback","user","accountRef","pendingWordsOverlay","setPendingBadge","updatePendingBadge",actual+"return setPendingWordsCount;");
 let previousDeps,previousCallback,badge=null,updates=0;const ref={current:"a"},fence=createPendingWordsFence();
 const useCallback=(fn,deps)=>{if(!previousDeps||deps.some((v,i)=>v!==previousDeps[i])){previousDeps=deps;previousCallback=fn;}return previousCallback;};
 const setPendingBadge=fn=>{const next=fn(badge);if(next!==badge){badge=next;updates++;}};
 const make=(id)=>render(useCallback,{id},ref,account=>fence.overlay(account),setPendingBadge,updatePendingBadge);
 const first=make("a");first(2);
 for(let n=0;n<20;n++){const callback=make("a");assert.equal(callback,first);callback(2);}
 assert.equal(updates,1);first(3);assert.equal(updates,2);
 const edit=fence.begin("a",["x","y"]);first(99);assert.equal(badge.count,3);assert.equal(fence.overlay("a").ticket,edit);
 ref.current="b";const other=make("b");assert.notEqual(other,first);first(9);assert.equal(updates,2);other(4);assert.deepEqual(badge,{userId:"b",count:4});
});
test("closed AddWordsSheet observation is gated and never advances mutation fence",()=>{
 assert.ok(sheet.includes("if(open&&pendingReadyOwner===userId)onQueueCountChange?.(pendingWords.length)"));
 assert.ok(sheet.includes("if(samePendingWords(current,newList)&&!overlay)return null"));
 assert.ok(sheet.includes('if(addSheetTab==="queue"&&pendingReadyOwner===userId)flushWordList'));
 assert.ok(nav.includes('capturePendingWordsRead(id)'));assert.ok(nav.includes('acceptsPendingWordsRead(ticket)'));
 assert.ok(nav.includes('key={user.id}'));assert.doesNotMatch(nav,/pendingLocalVersion\.current\+\+/);
});
