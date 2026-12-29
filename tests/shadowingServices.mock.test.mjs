import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const url=s=>"data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(s)).toString("base64");
const mockState={account:"a",rows:new Map([["a",["already"]],["b",["other"]]]),reads:0,writes:0,readFailure:false,writeFailure:false,delayRead:null};
const mock={
 auth:{getSession:async()=>({data:{session:mockState.account?{user:{id:mockState.account}}:null},error:null})},
 from(table){
  assert.equal(table,"profiles");let id,update=null;
  const q={select:()=>q,eq:(key,val)=>{assert.equal(key,"id");id=val;return q;},abortSignal:()=>q,update:data=>{update=data;return q;},single:async()=>{
    mockState.reads++;const result=[...(mockState.rows.get(id)??[])];if(mockState.delayRead)await mockState.delayRead;
    return mockState.readFailure?{data:null,error:Error("read failed")}:{data:{pending_words:result},error:null};
  },maybeSingle:async()=>{
    mockState.writes++;if(mockState.writeFailure)return {data:null,error:Error("write failed")};
    if(id!==mockState.account)return {data:null,error:null};
    mockState.rows.set(id,[...update.pending_words]);return {data:{id},error:null};
  }};return q;
 }};
globalThis.__shadowSupabase=mock;
const supabaseUrl=url("export const supabase=globalThis.__shadowSupabase;"),apiUrl=url("export function authedFetch(){throw Error('Provider/network call forbidden');}");
const read=name=>readFileSync(new URL("../src/lib/"+name+".ts",import.meta.url),"utf8");
const queueUrl=url(read("pendingWords").replace('"@/lib/supabase"',JSON.stringify(supabaseUrl)));
const ttsUrl=url(read("tts").replace('"@/lib/supabase"',JSON.stringify(supabaseUrl)).replace('"@/lib/authedFetch"',JSON.stringify(apiUrl)));
const {queuePendingWords}=await import(queueUrl),{speakSentence,stopSentence}=await import(ttsUrl);
const memory=new Map();globalThis.localStorage={setItem:(k,v)=>memory.set(k,v),getItem:k=>memory.get(k)??null};
test("pending queue actual helper serializes concurrent merges, dedupes words and confirms existing list",async()=>{
 await Promise.all([queuePendingWords("a",["新語","新語"]),queuePendingWords("a",["別の語"])]);
 assert.deepEqual(mockState.rows.get("a"),["already","新語","別の語"]);assert.equal(mockState.writes,2);
 await queuePendingWords("a",["新語"]);assert.equal(mockState.writes,2);
 assert.deepEqual(JSON.parse(memory.get("flashkado-word-list-a")),mockState.rows.get("a"));
});
test("read failure and write failure do not overwrite confirmed local/server queue",async()=>{
 const old=[...mockState.rows.get("a")],cache=memory.get("flashkado-word-list-a"),writes=mockState.writes;
 mockState.readFailure=true;await assert.rejects(queuePendingWords("a",["bad"]),/read failed/);mockState.readFailure=false;
 assert.equal(mockState.writes,writes);assert.deepEqual(mockState.rows.get("a"),old);assert.equal(memory.get("flashkado-word-list-a"),cache);
 mockState.writeFailure=true;await assert.rejects(queuePendingWords("a",["bad"]),/write failed/);mockState.writeFailure=false;
 assert.deepEqual(mockState.rows.get("a"),old);assert.equal(memory.get("flashkado-word-list-a"),cache);
});
test("account swap or passage exit while read pending prevents any write",async()=>{
 let release;mockState.delayRead=new Promise(resolve=>release=resolve);const reads=mockState.reads,writes=mockState.writes;
 const pending=queuePendingWords("a",["stale"]);while(mockState.reads===reads)await Promise.resolve();
 mockState.account="b";release();await assert.rejects(pending,{name:"AbortError"});assert.equal(mockState.writes,writes);assert.deepEqual(mockState.rows.get("b"),["other"]);
 mockState.delayRead=null;mockState.account="a";await assert.rejects(queuePendingWords("a",["stale"],()=>false),{name:"AbortError"});assert.equal(mockState.writes,writes);
});
test("actual speech helper uses Japanese browser voice, rate, error/cancel fencing and no provider",()=>{
 const utterances=[];let voices=[{lang:"en-US"}],ended=0,errors=0;
 globalThis.SpeechSynthesisUtterance=class{constructor(text){this.text=text}};
 globalThis.window={speechSynthesis:{getVoices:()=>voices,resume(){},cancel(){const old=utterances.at(-1);old?.onend?.();old?.onerror?.();},speak:u=>utterances.push(u)}};
 assert.equal(speakSentence("文。",{requireJapaneseVoice:true,onEnd:()=>ended++}),false);assert.equal(utterances.length,0);
 voices=[{lang:"ja-JP"}];assert.equal(speakSentence("文。",{rate:0.75,requireJapaneseVoice:true,onEnd:()=>ended++,onError:()=>errors++}),true);
 const first=utterances[0],stale=first.onend;assert.equal(first.lang,"ja-JP");assert.equal(first.rate,0.75);
 speakSentence("次。",{requireJapaneseVoice:true,onEnd:()=>ended++,onError:()=>errors++});stale();assert.equal(ended,0);
 utterances[1].onerror();assert.equal(errors,1);
 speakSentence("最後。",{requireJapaneseVoice:true,onEnd:()=>ended++});const late=utterances[2].onend;stopSentence();late();assert.equal(ended,0);
});
