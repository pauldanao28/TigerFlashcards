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
 let states=[],refs=[],effects=[],callbacks=[],index=0,refIndex=0,effectIndex=0,callbackIndex=0,pending=[],changed=false,listener=null,focus=[],writes=0,refreshes=0;
 const same=(a,b)=>a&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));
 const routine={account:"dummy-A",targets:{vocabulary:10,grammar:0,reading:5,listening:5,speaking:5},counts:{vocabulary:10,grammar:0,reading:3,listening:1,speaking:0},pending:{vocabulary:2,grammar:0,reading:0,listening:0,speaking:0},status:"pending",saveTargets:async()=>{writes++;return true},refresh:()=>refreshes++};
 const react={useState(init){const i=index++;if(!(i in states))states[i]=init;return [states[i],v=>{const next=typeof v==="function"?v(states[i]):v;if(!Object.is(next,states[i])){states[i]=next;changed=true}}]},
 useRef(init){const i=refIndex++;return refs[i]??(refs[i]={current:init??null})},
 useId:()=>":picker:",
 useCallback(fn,deps){const i=callbackIndex++;if(!same(callbacks[i]?.deps,deps))callbacks[i]={fn,deps};return callbacks[i].fn},
 useEffect(fn,deps){const i=effectIndex++;if(!same(effects[i]?.deps,deps)){pending.push(()=>{effects[i]?.cleanup?.();effects[i]={deps,cleanup:fn()}})}}};
 const jsx=(type,props)=>({type,props});
 let active=null,items=[];
 const modules={"react":react,"react/jsx-runtime":{jsx,jsxs:jsx},"next/link":{default:"Link"},"lucide-react":new Proxy({},{get:(_,key)=>key}),"@/context/RoutineCountContext":{useRoutineCount:()=>routine},"@/lib/routineCountModel":{COUNT_SKILLS:skills,normalizeTargets:x=>x}};
 const exports={};vm.runInNewContext(compiled.outputText,{exports,require:id=>{assert.ok(id in modules,id);return modules[id]},document:{get activeElement(){return active},addEventListener(_,fn){listener=fn},removeEventListener(_,fn){if(listener===fn)listener=null}}});
 let tree;
 function render(){let n=0;do{changed=false;index=refIndex=effectIndex=callbackIndex=0;pending=[];tree=exports.default({embedded});items=all(all().find(n=>n.props.role==="dialog")).filter(n=>["button","Link","input"].includes(n.type)&&n.props.tabIndex!==-1&&!n.props.disabled).map(n=>node(n));for(const n of all()){if(n.props.ref){const el=node(n);if(typeof n.props.ref==="function")n.props.ref(el);else n.props.ref.current=el}}pending.forEach(f=>f());assert.ok(++n<8)}while(changed);return tree}
 const nodes=new WeakMap();
 function node(n){if(!nodes.has(n))nodes.set(n,{focus(){active=this;focus.push(n.props["aria-label"]??label(n))},tabIndex:n.props.tabIndex??0,getClientRects:()=>[{}],querySelectorAll:()=>items,contains:x=>items.includes(x),scrollTop:37});return nodes.get(n)}
 function all(...args){const n=args.length?args[0]:tree;if(Array.isArray(n))return n.flatMap(all);if(!n||typeof n!=="object"||!n.props)return [];return [n,...all(n.props.children)]}
 function label(n){if(Array.isArray(n))return n.map(label).join("");if(typeof n==="string"||typeof n==="number")return String(n);if(!n?.props)return "";return label(n.props.children)}
 function btn(t){const n=all().find(n=>n.type==="button"&&(n.props["aria-label"]===t||label(n)===t));assert.ok(n,t);return n}
 function click(t){btn(t).props.onClick();render()}
 function open(){all().find(n=>n.props["aria-haspopup"]==="dialog").props.onClick();render()}
 function tabs(){return all().filter(n=>n.props.role==="tab")}
 function links(){return all().filter(n=>n.type==="Link")}
 function esc(){let prevented=false;listener({key:"Escape",preventDefault:()=>{prevented=true}});assert.ok(prevented);render()}
 function tabEvent(key,shiftKey=false){let prevented=false;listener({key,shiftKey,preventDefault:()=>{prevented=true}});return prevented}
 render();return {routine,render,all,label,btn,click,open,links,tabs,esc,focus,tabEvent,items:()=>items,active:()=>active,writes:()=>writes,refreshes:()=>refreshes};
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
