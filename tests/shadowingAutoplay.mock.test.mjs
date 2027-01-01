import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
function compile(path,deps){
 const out=ts.transpileModule(read(path),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
 assert.equal(out.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
 const exports={};new Function("exports","require",out.outputText)(exports,name=>{assert.ok(Object.hasOwn(deps,name),"Unexpected import: "+name);return deps[name];});return exports;
}
const japanese=compile("src/lib/japaneseText.ts",{}),shadow=compile("src/lib/shadowingSession.ts",{"./japaneseText":japanese});
let active;
const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));
function harness(){
 const slots=[];let pos=0,pending=[];
 const next=make=>{const i=pos++;if(!(i in slots))slots[i]=make();return slots[i];};
 const effect=(fn,deps,layout)=>{const slot=next(()=>({deps:undefined,cleanup:undefined,fn,layout,ran:false}));slot.fn=fn;
  if(!slot.ran||!same(slot.deps,deps)){slot.deps=deps;pending.push(slot);}};
 const run=slot=>{slot.cleanup?.();slot.cleanup=slot.fn();slot.ran=true;};
 return {
  useState:init=>{const slot=next(()=>({value:typeof init==="function"?init():init}));return [slot.value,value=>{slot.value=typeof value==="function"?value(slot.value):value;}];},
  useRef:init=>next(()=>({current:init})),
  useMemo:(fn,deps)=>{const slot=next(()=>({has:false}));if(!slot.has||!same(slot.deps,deps)){slot.value=fn();slot.deps=deps;slot.has=true;}return slot.value;},
  useEffect:(fn,deps)=>effect(fn,deps,false),useLayoutEffect:(fn,deps)=>effect(fn,deps,true),
  render(Component,props){active=this;pos=0;pending=[];const node=Component(props);active=null;for(const slot of pending.filter(s=>s.layout))run(slot);for(const slot of pending.filter(s=>!s.layout))run(slot);return node;},
  strictEffectReplay(){for(const slot of slots)if(slot.ran)slot.cleanup?.();for(const slot of slots)if(slot.ran)slot.cleanup=slot.fn();},
  unmount(){for(const slot of slots)if(slot.ran)slot.cleanup?.();}
 };
}
const react=Object.fromEntries(["useState","useRef","useMemo","useEffect","useLayoutEffect"].map(name=>[name,(...a)=>active[name](...a)]));
const jsx=(type,props,key)=>({type,props,key});
const runtime={jsx,jsxs:jsx,Fragment:"fragment"};
const components=Object.fromEntries(["ArrowLeft","BookOpen","Plus","RotateCcw","SkipForward","Check","X"].map(name=>[name,()=>null]));
const stub=()=>null,defaultStub={default:stub};
const text=node=>typeof node==="string"||typeof node==="number"?String(node):Array.isArray(node)?node.map(text).join(""):node?.props?text(node.props.children):"";
function find(node,predicate){if(!node)return;if(Array.isArray(node)){for(const v of node){const hit=find(v,predicate);if(hit)return hit;}return;}if(typeof node==="object"){if(predicate(node))return node;return find(node.props?.children,predicate);}}
const button=(tree,label)=>{const el=find(tree,n=>n.type==="button"&&text(n).includes(label));assert.ok(el,"Missing button: "+label);return el;};
function setup({voice=true}={}){
 let gesture=false,writes=0,stops=0,available=voice;
 const calls=[],listeners=new Map();
 globalThis.document={visibilityState:"visible",activeElement:null,addEventListener:(name,fn)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},removeEventListener:(name,fn)=>listeners.get(name)?.delete(fn)};
 const practice={epoch:"epoch1",level:"N4",minutes:2,target:2,completed:0,understood:true,label:"test",passage:{text:"朝ご飯を食べます。学校へ行きます。帰ります。",meaning:"meaning",vocabulary:[],questions:[]}};
 const view={ready:true,blocked:null,status:"local",state:{active:"p",passages:{p:practice},shelf:[],tombstones:{}},pending:[]};
 const sync={view,latest:{current:view},mutate:async action=>{assert.equal(action.kind,"repeat");writes++;practice.completed++;return true},retry(){},flush:async()=>{}};
 const speak=(sentence,opts)=>{assert.ok(gesture,"Speech MUST occur inside explicit click");calls.push({sentence,opts});return available;};
 const stop=()=>{stops++;};
 const tts={speakSentence:speak,stopSentence:stop,getJapaneseVoiceAvailability:()=>available?"available":"not-listed",watchJapaneseVoiceAvailability:fn=>{fn(available?"available":"not-listed");return()=>{}}};
 const Child=compile("src/components/ReadAloudShadowing.tsx",{"react":react,"react/jsx-runtime":runtime,"lucide-react":components,"@/components/TappableText":defaultStub,"@/components/WordLookupSheet":defaultStub,"@/context/AlertContext":{useAppAlert:()=>({showAlert(){}})},"@/hooks/useWordMining":{useWordMining:()=>({loadWordStatus:async()=>{},getVerifiedWordStatus(){}})},"@/hooks/useWordLookup":{useWordLookup:()=>{const [lookup,set]=react.useState(null);return {lookup,openLookup:()=>set({word:"朝"}),setEditWord(){},closeLookup:()=>set(null)};}},"@/lib/pendingWords":{queuePendingWords:async()=>{throw Error("Unexpected mutation")}},"@/lib/tts":tts,"@/lib/shadowingSession":shadow}).default;
 const Parent=compile("src/components/ReadingAloudDrill.tsx",{"react":react,"react/jsx-runtime":runtime,"lucide-react":components,"@/lib/routineCountModel":{countDay:()=>"2027-01-01"},"@/components/CustomSelect":defaultStub,"@/components/ReadAloudShadowing":{default:Child},"@/lib/shadowingSession":shadow,"@/lib/tts":tts,"@/lib/authedFetch":{authedFetch:()=>{throw Error("Unexpected provider")}},"@/context/AlertContext":{useAppAlert:()=>({showConfirm:async()=>true})},"@/lib/readAloudSession":{READ_LEVELS:["N4"],READ_ALOUD_SHELF_CAP:5},"@/lib/useReadAloudSync":{useReadAloudSync:()=>sync},"@/lib/readAloudSyncLegacy":{syncSnapshot:state=>({active:state.passages[state.active]??null,shelf:{entries:[]}})},"@/lib/readAloudSyncState":{observe:state=>state.active&&state.passages[state.active]?{id:state.active,...state.passages[state.active]}:null,legacyOverlapIds:()=>[]},"@/lib/readAloudSyncReview":{}}).default;
 const parent=harness();let child=null,prevMode=false,tree;
 function render(){const p=parent.render(Parent,{userId:"a",onClose(){}}),mode=p.type===Child;
  if(mode){if(!prevMode)child=harness();tree=child.render(Child,p.props);}
  else{if(prevMode){child.unmount();child=null;}tree=p;}prevMode=mode;return tree;
 }
 const click=el=>{assert.ok(!el.props.disabled,"disabled control");gesture=true;try{el.props.onClick();}finally{gesture=false;}};
 const fire=(fn,...args)=>{gesture=true;try{fn(...args);}finally{gesture=false;}};
 function close(){child?.unmount();parent.unmount();}
 return {render,click,fire,calls,view,practice,get writes(){return writes;},get stops(){return stops;},get child(){return child;},hide(){document.visibilityState="hidden";for(const fn of listeners.get("visibilitychange")??[])fn();},show(){document.visibilityState="visible";for(const fn of listeners.get("visibilitychange")??[])fn();},voiceReady(){available=true;},close};
}
const texts=h=>h.calls.map(c=>c.sentence);
test("real launcher and Next handlers speak once synchronously; StrictMode mount/re-render does not replay or cancel",async()=>{
 const h=setup();try{
 let tree=h.render(),start=button(tree,"Shadowing ·");h.click(start);assert.deepEqual(texts(h),["朝ご飯を食べます。"]);
 // Double firing the same stale launcher is fenced, and child mount does not cancel the original utterance.
 h.click(start);const stops=h.stops;tree=h.render();h.child.strictEffectReplay();tree=h.render();assert.equal(h.stops,stops);assert.equal(h.calls.length,1);
 const next=button(tree,"Next");h.click(next);assert.deepEqual(texts(h),["朝ご飯を食べます。","学校へ行きます。"]);h.click(next);assert.equal(h.calls.length,2);
 h.calls[0].opts.onEnd();tree=h.render();assert.ok(text(tree).includes("Sentence 2/3"));assert.equal(h.writes,0);
 h.click(button(tree,"Slow"));tree=h.render();assert.equal(h.calls.length,2);h.click(button(tree,"Replay"));assert.equal(h.calls.at(-1).opts.rate,0.75);
 tree=h.render();h.click(button(tree,"Next"));assert.equal(h.calls.at(-1).sentence,"帰ります。");assert.equal(h.calls.at(-1).opts.rate,0.75);
 tree=h.render();h.click(button(tree,"Finish passage"));await new Promise(resolve=>setImmediate(resolve));tree=h.render();assert.equal(h.writes,1);assert.equal(h.calls.length,4);assert.ok(text(tree).includes("One full passage read saved."));
 const startPass=button(tree,"Start next pass");h.click(startPass);h.click(startPass);assert.equal(h.calls.length,5);assert.equal(h.calls.at(-1).sentence,"朝ご飯を食べます。");assert.equal(h.calls.at(-1).opts.rate,0.75);
 }finally{h.close();}
});
test("real lookup, hidden page and exit stop speech; re-entry starts exactly once and stale callbacks cannot cancel it",()=>{
 const h=setup();try{
 let tree=h.render();h.click(button(tree,"Shadowing ·"));tree=h.render();
 const oldReplay=button(tree,"Replay"),oldBack=find(tree,n=>n.props?.["aria-label"]==="Return to Read Aloud"),word=find(tree,n=>typeof n.props?.onWordTap==="function");
 h.fire(word.props.onWordTap,"朝","あさ",{});tree=h.render();assert.equal(h.calls.length,1);
 const lookup=find(tree,n=>typeof n.props?.onClose==="function"&&n.props.lookup);assert.ok(lookup);const oldDismiss=lookup.props.onClose;
 h.fire(oldDismiss);tree=h.render();assert.equal(h.calls.length,1);
 h.hide();const afterHide=h.stops;h.show();tree=h.render();assert.equal(h.stops,afterHide);assert.equal(h.calls.length,1);
 h.click(oldBack);tree=h.render();h.click(button(tree,"Shadowing ·"));tree=h.render();const afterEnter=h.stops;h.fire(oldReplay.props.onClick);h.fire(oldBack.props.onClick);h.fire(oldDismiss);assert.equal(h.stops,afterEnter);assert.equal(h.calls.length,2);
 h.view.state.passages.p.epoch="epoch2";tree=h.render();assert.ok(button(tree,"Shadowing ·"));assert.ok(h.stops>afterEnter);assert.equal(h.calls.length,2);
 }finally{h.close();}
});
test("voice failure does not advance; explicitly replay after voice returns and no automatic retry on mount",()=>{
 const h=setup({voice:false});try{let tree=h.render();h.click(button(tree,"Shadowing ·"));tree=h.render();assert.equal(h.calls.length,1);assert.ok(text(tree).includes("Tap Replay"));h.voiceReady();tree=h.render();assert.equal(h.calls.length,1);h.click(button(tree,"Replay"));assert.equal(h.calls.length,2);assert.equal(h.writes,0);}finally{h.close();}
});
