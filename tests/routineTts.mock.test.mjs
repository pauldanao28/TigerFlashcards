import test from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";
const source=readFileSync(new URL("../src/lib/tts.ts",import.meta.url),"utf8");
test("actual TTS media callbacks: no fetch-wait time, start/pause/resume/end, stale response cancelled",async()=>{
  const oldTimer=globalThis.setTimeout;globalThis.setTimeout=()=>0;
  let resolveFetch;const audios=[],utterances=[],states=[];
  globalThis.localStorage={getItem:()=>null};
  globalThis.window={speechSynthesis:{resume(){},cancel(){},getVoices(){return[]},speak(u){utterances.push(u)}}};
  globalThis.SpeechSynthesisUtterance=class {constructor(text){this.text=text;}};
  globalThis.Audio=class {constructor(url){this.url=url;this.events={};audios.push(this)}addEventListener(event,fn){(this.events[event]??=[]).push(fn)}emit(event){for(const fn of this.events[event]??[])fn()}play(){return Promise.resolve()}pause(){this.emit("pause")}};
  globalThis.__ttsFetch=()=>new Promise(resolve=>{resolveFetch=()=>resolve({ok:true,blob:async()=>new Blob(["x"])})});
  const code=source.replace('import { authedFetch } from "@/lib/authedFetch";','const authedFetch=globalThis.__ttsFetch;').replace('import { supabase } from "@/lib/supabase";','const supabase={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{is_admin:true}})})})})};');
  const mod=await import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(code)).toString("base64"));
  try{
    await mod.playTTS("fallback","ja-JP",{onPlaybackState:v=>states.push(v)});
    assert.deepEqual(states,[]);utterances[0].onstart();utterances[0].onpause();utterances[0].onresume();utterances[0].onend();
    assert.deepEqual(states,[true,false,true,false]);states.length=0;
    await mod.primeTtsEligibility("a");
    const pending=mod.playTTS("remote","ja-JP",{onPlaybackState:v=>states.push(v)});
    assert.equal(audios.length,0);assert.deepEqual(states,[]);resolveFetch();await pending;
    assert.equal(audios.length,1);assert.deepEqual(states,[]);audios[0].emit("playing");audios[0].emit("waiting");audios[0].emit("playing");audios[0].emit("ended");assert.deepEqual(states,[true,false,true,false]);
    const stale=mod.playTTS("stale","ja-JP",{onPlaybackState:v=>states.push(v)});mod.stopTTS();resolveFetch();await stale;assert.equal(audios.length,1);
  }finally{globalThis.setTimeout=oldTimer;mod.stopTTS();}
});
