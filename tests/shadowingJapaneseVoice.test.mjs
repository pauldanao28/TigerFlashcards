import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

// Invoke exact browser TTS source with only unrelated network imports stubbed.
// No real device speech or network call; fake engine enforces gesture semantics.
const load=(source)=>import("data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(source)).toString("base64"));
const tts=await load(readFileSync(new URL("../src/lib/tts.ts",import.meta.url),"utf8")
  .replace('import { authedFetch } from "@/lib/authedFetch";','const authedFetch=()=>{throw Error("network forbidden")};')
  .replace('import { supabase } from "@/lib/supabase";','const supabase={from(){throw Error("DB forbidden")}};'));
const japanese=await load(readFileSync(new URL("../src/lib/japaneseText.ts",import.meta.url),"utf8"));
const source=readFileSync(new URL("../src/lib/shadowingSession.ts",import.meta.url),"utf8")
  .replace('import {splitSentences,stripFurigana} from "./japaneseText";','const {splitSentences,stripFurigana}=globalThis.__shadowingJapaneseText;');
globalThis.__shadowingJapaneseText=japanese;
const {createShadowSpeech}=await load(source);
delete globalThis.__shadowingJapaneseText;
function engine(voices=[],{throws=false,unavailable=false}={}){
  const calls=[], states=[], synth=new EventTarget(), win=new EventTarget(), doc=new EventTarget();
  let gesture=false, voiceList=voices, canceled=0;
  Object.assign(synth,{
    getVoices(){return voiceList}, resume(){}, cancel(){canceled++},
    speak(u){assert.equal(gesture,true,"no asynchronous or non-gesture speech");calls.push(u);if(throws)throw Error("synthesis exception");},
  });
  globalThis.window=win;globalThis.document=doc;
  if(!unavailable){win.speechSynthesis=synth;globalThis.SpeechSynthesisUtterance=class{constructor(text){this.text=text;this.voice=null;}};}
  else delete globalThis.SpeechSynthesisUtterance;
  const speech=createShadowSpeech({speak:tts.speakSentence,stop:tts.stopSentence},state=>states.push(state));
  function click(rate=1){gesture=true;try{speech.replay("日本語です。",rate);}finally{gesture=false;}}
  function update(v, event="voiceschanged"){voiceList=v;(event==="focus"?win:event==="visibilitychange"?doc:synth).dispatchEvent(new Event(event));}
  return {calls,states,click,update,speech,synth,win,doc,cancelCount:()=>canceled};
}
const jp={lang:"ja-JP",localService:true}, eng={lang:"en-US",localService:true};
test("empty Android/PWA roster does not preemptively reject ja-JP default, success on actual callbacks",()=>{
  const e=engine(); e.click(0.75);
  assert.equal(e.calls.length,1);assert.equal(e.calls[0].lang,"ja-JP");assert.equal(e.calls[0].voice,null);assert.equal(e.calls[0].rate,0.75);
  assert.equal(e.states.at(-1),"playing");
  e.calls[0].onend();assert.equal(e.states.at(-1),"idle");e.speech.stop();
});
test("delayed enumeration refreshes availability, never autoplays; next explicit tap chooses Japanese",()=>{
  const e=engine(), actual=[];const stop=tts.watchJapaneseVoiceAvailability(v=>actual.push(v));
  assert.deepEqual(actual,["unknown"]);e.update([eng,jp]);assert.deepEqual(actual,["unknown","available"]);assert.equal(e.calls.length,0);
  e.click();assert.equal(e.calls[0].voice,jp);e.calls[0].onend();stop();e.update([]);assert.deepEqual(actual,["unknown","available"]);e.speech.stop();
});
test("only non-Japanese advertised: no wrong voice; refresh via focus/visibility on installed PWA, explicit retry",()=>{
  const e=engine([eng]),actual=[];const stop=tts.watchJapaneseVoiceAvailability(v=>actual.push(v));
  e.click();assert.equal(e.calls.length,0);assert.equal(e.states.at(-1),"unavailable");assert.equal(actual.at(-1),"not-listed");
  e.update([jp],"focus");assert.equal(actual.at(-1),"available");assert.equal(e.calls.length,0);
  e.update([eng],"visibilitychange");assert.equal(actual.at(-1),"not-listed");e.update([jp],"visibilitychange");
  e.click();assert.equal(e.calls[0].voice,jp);e.calls[0].onend();stop();e.speech.stop();
});
test("Japanese local preferred, case/underscore variants allowed, no English explicit fallback",()=>{
  const e=engine([eng,{lang:"ja-JP",localService:false},{lang:"ja",localService:true},jp]);e.click();assert.equal(e.calls[0].voice,jp);e.calls[0].onend();
  const variant={lang:"JA_jp",localService:true};e.update([eng,variant]);e.click();assert.equal(e.calls[1].voice,variant);e.calls[1].onend();e.speech.stop();
});
test("empty roster true engine failure is reported; delayed voice retry works; stale callback ignored",()=>{
  const e=engine();e.click();const old=e.calls[0].onerror;e.calls[0].onerror();assert.equal(e.states.at(-1),"unavailable");
  e.update([jp]);e.click();old();assert.equal(e.states.at(-1),"playing");e.speech.stop();assert.equal(e.calls[1].onend,null);assert.equal(e.states.at(-1),"idle");
});
test("browser missing actual speech API: reports unsupported and no call",()=>{
  const e=engine([],{unavailable:true});const values=[];const stop=tts.watchJapaneseVoiceAvailability(v=>values.push(v));e.click();
  assert.deepEqual(values,["unsupported"]);assert.equal(e.calls.length,0);assert.equal(e.states.at(-1),"unavailable");stop();e.speech.stop();
});
test("synchronous synthesis throw releases UI and detaches stale handlers",()=>{
  const e=engine([],{throws:true});e.click();assert.equal(e.states.at(-1),"unavailable");assert.equal(e.calls[0].onend,null);assert.equal(e.calls[0].onerror,null);e.speech.stop();
});
test("Reader's non-strict path retains language-tag fallback even with English-only roster",()=>{
  const e=engine([eng]);
  // Use controller gesture wrapper: substitute strict driver option only for this test.
  const direct=e.synth.speak;e.synth.speak=u=>{e.calls.push(u)};
  assert.equal(tts.speakSentence("日本語。"),true);assert.equal(e.calls[0].lang,"ja-JP");assert.equal(e.calls[0].voice,null);
  e.synth.speak=direct;tts.stopSentence();
});
test("mounted source remains explicit replay and no auto progression",()=>{
  const component=readFileSync(new URL("../src/components/ReadAloudShadowing.tsx",import.meta.url),"utf8");
  assert.match(component,/useEffect\(\(\)=>watchJapaneseVoiceAvailability\(setVoiceAvailability\),\[\]\)/);
  assert.match(component,/setVoiceAvailability\(getJapaneseVoiceAvailability\(\)\);\s*speech.replay\(sentences\[current.index\],rate\)/);
  assert.match(component,/onClick=\{replay\}/);assert.match(component,/install Japanese voice data/);
  assert.equal((component.match(/speech\.replay\(/g)||[]).length,1);
});
