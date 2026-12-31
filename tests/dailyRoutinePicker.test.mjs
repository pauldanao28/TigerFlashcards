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
 useRef(){const i=refIndex++;return refs[i]??(refs[i]={current:{focus:()=>focus.push(i)}})},
 useId:()=>":picker:",
 useCallback(fn,deps){const i=callbackIndex++;if(!same(callbacks[i]?.deps,deps))callbacks[i]={fn,deps};return callbacks[i].fn},
 useEffect(fn,deps){const i=effectIndex++;if(!same(effects[i]?.deps,deps)){pending.push(()=>{effects[i]?.cleanup?.();effects[i]={deps,cleanup:fn()}})}}};
 const jsx=(type,props)=>({type,props});
 const modules={"react":react,"react/jsx-runtime":{jsx,jsxs:jsx},"next/link":{default:"Link"},"lucide-react":new Proxy({},{get:(_,key)=>key}),"@/context/RoutineCountContext":{useRoutineCount:()=>routine},"@/lib/routineCountModel":{COUNT_SKILLS:skills,normalizeTargets:x=>x}};
 const exports={};vm.runInNewContext(compiled.outputText,{exports,require:id=>{assert.ok(id in modules,id);return modules[id]},document:{addEventListener(_,fn){listener=fn},removeEventListener(_,fn){if(listener===fn)listener=null}}});
 let tree;
 function render(){let n=0;do{changed=false;index=refIndex=effectIndex=callbackIndex=0;pending=[];tree=exports.default({embedded});pending.forEach(f=>f());assert.ok(++n<8)}while(changed);return tree}
 function all(...args){const n=args.length?args[0]:tree;if(Array.isArray(n))return n.flatMap(all);if(!n||typeof n!=="object"||!n.props)return [];return [n,...all(n.props.children)]}
 function label(n){if(Array.isArray(n))return n.map(label).join("");if(typeof n==="string"||typeof n==="number")return String(n);if(!n?.props)return "";return label(n.props.children)}
 function btn(t){const n=all().find(n=>n.type==="button"&&(n.props["aria-label"]===t||label(n)===t));assert.ok(n,t);return n}
 function click(t){btn(t).props.onClick();render()}
 function open(){all().find(n=>n.props["aria-haspopup"]==="dialog").props.onClick();render()}
 function links(){return all().filter(n=>n.type==="Link")}
 function esc(){let prevented=false;listener({key:"Escape",preventDefault:()=>{prevented=true}});assert.ok(prevented);render()}
 render();return {routine,render,all,label,btn,click,open,links,esc,focus,writes:()=>writes,refreshes:()=>refreshes};
}
test("all five Practice controls reveal exact route choices, single expansion, no prefetch/no writes",()=>{
 const f=fixture();f.open();assert.equal(f.links().length,0);
 names.forEach((name,i)=>{
  f.click("Practice "+name);
  assert.equal(f.btn("Practice "+name).props["aria-expanded"],true);
  const panel=f.all().find(n=>n.props.id===f.btn("Practice "+name).props["aria-controls"]);
  assert.equal(panel.props.hidden,false);
  assert.deepEqual(f.links().map(n=>n.props.href),routes[i]);
  assert.ok(f.links().every(n=>n.props.prefetch===false));
  assert.equal(names.filter(n=>f.btn("Practice "+n).props["aria-expanded"]).length,1);
 });
 f.click("Practice Speaking");assert.equal(f.links().length,0);
 assert.equal(f.writes(),0);assert.equal(f.refreshes(),0);
});
test("mixed mode descriptions and actual navigation reset embedded picker without writes",()=>{
 const f=fixture(true);f.open();f.click("Practice Reading");
 assert.match(f.label(f.links()[2]),/Japanese → English/);
 f.click("Practice Speaking");
 assert.match(f.label(f.links()[0]),/English → Japanese/);
 assert.match(f.label(f.links()[1]),/production/);
 assert.match(f.label(f.links()[3]),/Choose a vocabulary card first/);
 f.links()[3].props.onNavigate();f.render();assert.ok(!f.all().some(n=>n.props.role==="dialog"));
 f.open();assert.equal(f.links().length,0);assert.equal(f.writes(),0);
});
test("editing clears picker, keeps draft behavior and completed/off skills available",()=>{
 const f=fixture();f.open();f.click("Practice Vocabulary");assert.ok(f.links().length);
 f.click("Practice Grammar");assert.ok(f.links().length);
 f.click("Adjust goals");assert.equal(f.links().length,0);
 const input=f.all().find(n=>n.type==="input");assert.equal(input.props.value,10);
 input.props.onChange({target:{value:"12"}});f.render();assert.equal(f.all().find(n=>n.type==="input").props.value,12);
 f.click("Cancel");assert.equal(f.links().length,0);assert.equal(f.routine.targets.vocabulary,10);assert.equal(f.writes(),0);
});
test("Escape and close restore focus; previous selection never survives account switch",()=>{
 const f=fixture();f.open();f.click("Practice Listening");f.esc();assert.equal(f.focus.at(-1),0);
 f.open();assert.equal(f.links().length,0);f.click("Practice Speaking");f.click("Close routine");assert.equal(f.focus.at(-1),0);
 f.open();f.click("Practice Reading");f.routine.account="dummy-B";f.render();assert.ok(!f.all().some(n=>n.props.role==="dialog"));
 f.open();assert.equal(f.links().length,0);assert.equal(f.writes(),0);
});
