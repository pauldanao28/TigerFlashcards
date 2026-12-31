import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source=fs.readFileSync(new URL("../src/components/DailyJapaneseRoutine.tsx",import.meta.url),"utf8");
const compiled=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
assert.equal(compiled.diagnostics.length,0);
const skills=["vocabulary","grammar","reading","listening","speaking"];
const names=["Vocabulary","Grammar","Reading","Listening","Speaking"];
const routes=[
 ["/study","/quizzes?open=weak_words","/study/kana","/minigames/speed-match","/minigames/survival","/minigames/kanji-rain"],
 ["/quizzes?open=grammar","/learn/n5","/learn/n4","/learn/n3","/learn/n2","/learn/n1"],
 ["/quizzes?open=reader","/quizzes?open=sentence","/quizzes?open=conversation","/quizzes?open=reading_aloud"],
 ["/quizzes?open=listening","/quizzes?open=watch","/minigames/type-hear"],
 ["/quizzes?open=conversation","/quizzes?open=sentence","/quizzes?open=reading_aloud","/stats"],
];
// Synthetic hook/JSX harness: invoke the actual component, handlers and effects without DOM, auth or backend.
function fixture(embedded=false){
 let states=[],refs=[],effects=[],callbacks=[],index=0,refIndex=0,effectIndex=0,callbackIndex=0,pending=[],changed=false,listeners=new Map(),windowListeners=new Map(),focus=[],writes=0,refreshes=0,navigations=[],pointerCaptures=new Set();
 const same=(a,b)=>a&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));
 const routine={account:"dummy-A",targets:{vocabulary:10,grammar:0,reading:5,listening:5,speaking:5},counts:{vocabulary:10,grammar:0,reading:3,listening:1,speaking:0},pending:{vocabulary:2,grammar:0,reading:0,listening:0,speaking:0},status:"pending",saveTargets:async()=>{writes++;return true},refresh:()=>refreshes++};
 const react={useState(init){const i=index++;if(!(i in states))states[i]=init;return [states[i],v=>{const next=typeof v==="function"?v(states[i]):v;if(!Object.is(next,states[i])){states[i]=next;changed=true}}]},
 useRef(init){const i=refIndex++;return refs[i]??(refs[i]={current:init??null})},
 useId:()=>":picker:",
 useCallback(fn,deps){const i=callbackIndex++;if(!same(callbacks[i]?.deps,deps))callbacks[i]={fn,deps};return callbacks[i].fn},
 useEffect(fn,deps){const i=effectIndex++;if(!same(effects[i]?.deps,deps)){pending.push(()=>{effects[i]?.cleanup?.();effects[i]={deps,cleanup:fn()}})}}};
 const jsx=(type,props)=>({type,props});
 let active=null,items=[];
 const modules={"react":react,"react/jsx-runtime":{jsx,jsxs:jsx},"next/link":{default:"Link"},"next/navigation":{useRouter:()=>({push:href=>navigations.push(href)})},"lucide-react":new Proxy({},{get:(_,key)=>key}),"@/context/RoutineCountContext":{useRoutineCount:()=>routine},"@/lib/routineCountModel":{COUNT_SKILLS:skills,normalizeTargets:x=>x}};
 let viewport={width:320,height:640},hitRow=null;
 const exports={};vm.runInNewContext(compiled.outputText,{exports,require:id=>{assert.ok(id in modules,id);return modules[id]},
 document:{get activeElement(){return active},addEventListener(type,fn){listeners.set(type,fn)},removeEventListener(type,fn){if(listeners.get(type)===fn)listeners.delete(type)},
 elementFromPoint(x,y){if(x<0||x>=viewport.width||y<0||y>=viewport.height)return null;return hitRow===null?null:node(links()[hitRow])}},
 window:{addEventListener(type,fn){windowListeners.set(type,fn)},removeEventListener(type,fn){if(windowListeners.get(type)===fn)windowListeners.delete(type)}}});
 let tree;
 function render(){let n=0;do{changed=false;index=refIndex=effectIndex=callbackIndex=0;pending=[];tree=exports.default({embedded});items=all(all().find(n=>n.props.role==="dialog")).filter(n=>["button","Link","input"].includes(n.type)&&n.props.tabIndex!==-1&&!n.props.disabled).map(n=>node(n));for(const n of all()){if(n.props.ref){const el=node(n);if(typeof n.props.ref==="function")n.props.ref(el);else n.props.ref.current=el}}pending.forEach(f=>f());assert.ok(++n<8)}while(changed);return tree}
 const nodes=new WeakMap();
 function node(n){if(!nodes.has(n))nodes.set(n,{focus(){active=this;focus.push(n.props["aria-label"]??label(n))},tabIndex:n.props.tabIndex??0,getClientRects:()=>[{}],querySelectorAll:()=>items,contains:x=>items.includes(x),scrollTop:37,
 setPointerCapture:id=>pointerCaptures.add(id),hasPointerCapture:id=>pointerCaptures.has(id),releasePointerCapture:id=>pointerCaptures.delete(id),
 dataset:{practiceChoice:n.props["data-practice-choice"]===undefined?undefined:String(n.props["data-practice-choice"]),practiceSkill:n.props["data-practice-skill"]},
 closest(selector){return selector==="[data-practice-choice]"&&this.dataset.practiceChoice!==undefined?this:null}});return nodes.get(n)}
 function all(...args){const n=args.length?args[0]:tree;if(Array.isArray(n))return n.flatMap(all);if(!n||typeof n!=="object"||!n.props)return [];return [n,...all(n.props.children)]}
 function label(n){if(Array.isArray(n))return n.map(label).join("");if(typeof n==="string"||typeof n==="number")return String(n);if(!n?.props)return "";return label(n.props.children)}
 function btn(t){const n=all().find(n=>n.type==="button"&&(n.props["aria-label"]===t||label(n)===t));assert.ok(n,t);return n}
 function click(t){btn(t).props.onClick();render()}
 function open(){all().find(n=>n.props["aria-haspopup"]==="dialog").props.onClick();render()}
 function tabs(){return all().filter(n=>n.props.role==="tab")}
 function links(){return all().filter(n=>n.type==="Link")}
 function esc(){let prevented=false;listeners.get("keydown")({key:"Escape",preventDefault:()=>{prevented=true}});assert.ok(prevented);render()}
 function tabEvent(key,shiftKey=false){let prevented=false;listeners.get("keydown")({key,shiftKey,preventDefault:()=>{prevented=true}});return prevented}
 const gesture=(name,id,step,{x=40,y=100,row=null,pointerType="touch",primary=true,button=0}={})=>{
  hitRow=row;
  const event={pointerId:id,pointerType,isPrimary:primary,button,clientX:x,clientY:y,preventDefault(){this.prevented=true}};
  if(["pointerdown","pointerup","pointercancel"].includes(step))listeners.get(step)?.(event);
  const tab=tabs().find(n=>n.props["aria-label"]===name);
  const handlers={pointerdown:"onPointerDown",pointermove:"onPointerMove",pointerup:"onPointerUp",pointercancel:"onPointerCancel",lostpointercapture:"onLostPointerCapture"};
  if(tab)tab.props[handlers[step]]?.({...event,currentTarget:node(tab)});
  render();
 };
 const nativeRowClick=(i,detail=1)=>{let prevented=false;const link=links()[i];link.props.onClick({detail,preventDefault(){prevented=true}});if(!prevented){navigations.push(link.props.href);link.props.onNavigate();render()}return prevented};
 const externalPointer=(step,id)=>listeners.get(step)?.({pointerId:id});
 render();return {routine,render,all,label,btn,click,open,links,tabs,esc,focus,tabEvent,items:()=>items,active:()=>active,writes:()=>writes,refreshes:()=>refreshes,gesture,nativeRowClick,navigations,pointerCaptures,externalPointer,setViewport:(width,height)=>viewport={width,height},blur:()=>{windowListeners.get("blur")?.();render()}};
}
test("all five Practice entry points preselect correct tab, switch all 23 exact activities",()=>{
 const f=fixture();f.open();assert.equal(f.links().length,0);
 names.forEach((name,i)=>{
  f.click("Practice "+name);
  assert.equal(f.all().filter(n=>n.props.role==="dialog").length,1);
  assert.equal(f.tabs().length,5);
  assert.equal(f.tabs()[i].props["aria-selected"],true);
  assert.equal(f.tabs()[i].props.tabIndex,0);
  assert.equal(f.tabs().filter(n=>n.props["aria-selected"]).length,1);
  assert.deepEqual(f.links().map(n=>n.props.href),routes[i]);
  assert.ok(f.links().every(n=>n.props.prefetch===false));
  assert.equal(f.focus.at(-1),name);
  f.click("Back to daily routine");assert.equal(f.links().length,0);
  assert.equal(f.focus.at(-1),"Practice "+name);
 });
 f.click("Practice Listening");names.forEach((name,i)=>{f.click(name);assert.deepEqual(f.links().map(n=>n.props.href),routes[i])});
 assert.equal(f.writes(),0);assert.equal(f.refreshes(),0);
});
test("mixed mode descriptions and navigation close/reset embedded picker",()=>{
 const f=fixture(true);f.open();f.click("Practice Reading");
 assert.match(f.label(f.links()[2]),/Japanese → English/);
 f.click("Speaking");
 assert.match(f.label(f.links()[0]),/English → Japanese/);
 assert.match(f.label(f.links()[1]),/production/);
 assert.match(f.label(f.links()[3]),/Choose a vocabulary card first/);
 f.links()[3].props.onNavigate();f.render();assert.ok(!f.all().some(n=>n.props.role==="dialog"));
 f.open();assert.equal(f.links().length,0);assert.equal(f.writes(),0);
});
test("editing, completed/off skills and original goals stay intact",()=>{
 const f=fixture();f.open();f.click("Practice Vocabulary");assert.ok(f.links().length);
 f.click("Grammar");assert.ok(f.links().length);
 f.click("Back to daily routine");f.click("Adjust goals");assert.equal(f.links().length,0);
 const input=f.all().find(n=>n.type==="input");assert.equal(input.props.value,10);
 input.props.onChange({target:{value:"12"}});f.render();assert.equal(f.all().find(n=>n.type==="input").props.value,12);
 f.click("Cancel");assert.equal(f.links().length,0);assert.equal(f.routine.targets.vocabulary,10);assert.equal(f.writes(),0);
});
test("Escape close and account switch reset picker",()=>{
 const f=fixture();f.open();f.click("Practice Listening");f.esc();assert.match(f.focus.at(-1),/Daily Routine/);
 f.open();assert.equal(f.links().length,0);f.click("Practice Speaking");f.click("Close routine");assert.match(f.focus.at(-1),/Daily Routine/);
 f.open();f.click("Practice Reading");f.routine.account="dummy-B";f.render();assert.ok(!f.all().some(n=>n.props.role==="dialog"));
 f.open();assert.equal(f.links().length,0);assert.equal(f.writes(),0);
});
test("keyboard tab selection wraps and Home/End activate instant list",()=>{
 const f=fixture();f.open();f.click("Practice Vocabulary");
 function key(key){let prevented=false;const current=f.tabs().find(n=>n.props["aria-selected"]);current.props.onKeyDown({key,preventDefault(){prevented=true}});assert.ok(prevented);f.render()}
 key("ArrowLeft");assert.deepEqual(f.links().map(n=>n.props.href),routes[4]);
 key("ArrowRight");assert.deepEqual(f.links().map(n=>n.props.href),routes[0]);
 key("End");assert.equal(f.focus.at(-1),"Speaking");key("Home");assert.equal(f.focus.at(-1),"Vocabulary");
});
test("tab trap wraps dialog focus in both directions",()=>{
 const f=fixture();f.open();f.click("Practice Listening");const items=f.items();items.at(-1).focus();assert.ok(f.tabEvent("Tab"));assert.equal(f.active(),items[0]);items[0].focus();assert.ok(f.tabEvent("Tab",true));assert.equal(f.active(),items.at(-1));
});

test("picker height is identical across five tabs and both mobile sizes; only list scrolls",()=>{
 for(const [w,h] of [[320,640],[390,844]]){
  const f=fixture();f.setViewport(w,h);f.open();f.click("Practice Vocabulary");
  let expected;
  for(const name of names){
   f.click(name);
   const dialog=f.all().find(n=>n.props.role==="dialog"),panel=f.all().find(n=>n.props.role==="tabpanel"),tablist=f.all().find(n=>n.props.role==="tablist");
   assert.match(dialog.props.className,/h-\[min\(31rem,92dvh\)\]/);
   if(expected)assert.equal(dialog.props.className,expected);else expected=dialog.props.className;
   assert.match(panel.props.className,/flex-1.*overflow-y-auto/);
   assert.doesNotMatch(panel.props.className,/touch-none/);
   assert.match(tablist.props.className,/shrink-0/);
   assert.ok(f.tabs().every(t=>t.props.className.includes("touch-none")));
   assert.ok(f.links().every(t=>t.props.className.includes("min-h-[44px]")));
  }
 }
});
test("touch press selects skill immediately, drag highlights only valid row, release routes exactly once",()=>{
 for(const [w,h] of [[320,640],[390,844]]){
  const f=fixture();f.setViewport(w,h);f.open();f.click("Practice Vocabulary");
  f.gesture("Listening",1,"pointerdown",{x:230,y:100});
  assert.equal(f.tabs()[3].props["aria-selected"],true);assert.ok(f.pointerCaptures.has(1));
  f.gesture("Listening",1,"pointermove",{x:231,y:102,row:0});assert.ok(!f.links().some(n=>n.props.className.includes("ring-2")));
  f.gesture("Listening",1,"pointermove",{x:150,y:220,row:1});
  assert.ok(f.links()[1].props.className.includes("ring-2"));assert.equal(f.links().filter(n=>n.props.className.includes("ring-2")).length,1);
  f.gesture("Listening",1,"pointermove",{x:150,y:264,row:2});
  assert.ok(f.links()[2].props.className.includes("ring-2"));assert.ok(!f.links()[1].props.className.includes("ring-2"));
  f.gesture("Listening",1,"pointerup",{x:150,y:264,row:2});
  f.gesture("Listening",1,"pointerup",{x:150,y:264,row:2});
  assert.deepEqual(f.navigations,[routes[3][2]]);assert.ok(!f.pointerCaptures.has(1));assert.ok(!f.all().some(n=>n.props.role==="dialog"));
  assert.equal(f.writes(),0);assert.equal(f.refreshes(),0);
 }
});
test("off-row release, lost capture, pointer cancel, blur and second finger never route",()=>{
 for(const how of ["outside","lost","cancel","blur","multi"]){
  const f=fixture();f.open();f.click("Practice Vocabulary");f.gesture("Reading",1,"pointerdown",{x:160,y:100});f.gesture("Reading",1,"pointermove",{x:160,y:225,row:1});
  assert.ok(f.links()[1].props.className.includes("ring-2"));
  if(how==="outside")f.gesture("Reading",1,"pointerup",{x:400,y:400,row:1});
  if(how==="lost")f.gesture("Reading",1,"lostpointercapture");
  if(how==="cancel")f.gesture("Reading",1,"pointercancel");
  if(how==="blur")f.blur();
  if(how==="multi"){f.externalPointer("pointerdown",2);f.render();assert.equal(f.nativeRowClick(1),true);f.externalPointer("pointerup",2)}
  f.gesture("Reading",1,"pointerup",{x:160,y:225,row:1});
  assert.equal(f.navigations.length,0);assert.ok(!f.links().some(n=>n.props.className.includes("ring-2")));assert.ok(!f.pointerCaptures.has(1));
  // Any subsequent click from the cancelled gesture is suppressed. A fresh independent tap works.
  assert.equal(f.nativeRowClick(1),true);f.externalPointer("pointerdown",3);f.externalPointer("pointerup",3);
  assert.equal(f.nativeRowClick(1),false);assert.deepEqual(f.navigations,[routes[2][1]]);
 }
});
test("a tab tap, mouse pointer or normal list scroll does not drag or route; keyboard link remains selectable",()=>{
 const f=fixture();f.open();f.click("Practice Vocabulary");
 f.gesture("Grammar",1,"pointerdown");f.gesture("Grammar",1,"pointerup",{row:0});assert.equal(f.navigations.length,0);assert.deepEqual(f.links().map(n=>n.props.href),routes[1]);
 f.gesture("Listening",2,"pointerdown",{pointerType:"mouse"});f.gesture("Listening",2,"pointermove",{pointerType:"mouse",row:1});f.gesture("Listening",2,"pointerup",{pointerType:"mouse",row:1});
 assert.equal(f.navigations.length,0);f.click("Listening");
 f.externalPointer("pointerdown",3);f.externalPointer("pointercancel",3);f.render();assert.equal(f.navigations.length,0);
 assert.equal(f.nativeRowClick(1,0),false);assert.deepEqual(f.navigations,[routes[3][1]]);
});
test("closing or switching account during active gesture clears capture, no late route",()=>{
 for(const how of ["close","account","back"]){
  const f=fixture();f.open();f.click("Practice Vocabulary");f.gesture("Reading",1,"pointerdown");f.gesture("Reading",1,"pointermove",{x:160,y:225,row:1});
  if(how==="close")f.click("Close routine");
  else if(how==="account"){f.routine.account="dummy-B";f.render()}
  else f.click("Back to daily routine");
  assert.ok(!f.pointerCaptures.has(1));assert.equal(f.navigations.length,0);
  f.gesture("Reading",1,"pointerup",{x:160,y:225,row:1});assert.equal(f.navigations.length,0);
 }
});
