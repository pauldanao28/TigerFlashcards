import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
const require=createRequire(import.meta.url),ts=require("typescript"),React=require("react"),{create,act}=require("react-test-renderer");
const source=path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
function moduleWith(path,imports={}){
 let code=ts.transpileModule(source(path),{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const [key,value] of Object.entries(imports))code=code.replaceAll(JSON.stringify(key),JSON.stringify(value));
 return url(code);
}
const react=pathToFileURL(require.resolve("react")).href,jsx=pathToFileURL(require.resolve("react/jsx-runtime")).href;
const model=moduleWith("lib/routineCountModel.ts"),session=moduleWith("lib/readAloudSession.ts");
const state=moduleWith("lib/readAloudSyncState.ts",{"./readAloudSession":session});
const outbox=moduleWith("lib/readAloudSyncOutbox.ts",{"./readAloudSyncState":state,"./routineCountModel":model});
const legacy=moduleWith("lib/readAloudSyncLegacy.ts",{"./readAloudSession":session,"./readAloudSyncState":state});
const review=moduleWith("lib/readAloudSyncReview.ts",{"./readAloudSyncState":state});
const japanese=moduleWith("lib/japaneseText.ts");
const shadow=moduleWith("lib/shadowingSession.ts",{"./japaneseText":japanese});
const icons=url("export const BookOpen=()=>null,Check=()=>null,RotateCcw=()=>null,X=()=>null");
const empty=url("export default ()=>null");
const shadowBoundary=url("export default function Shadow(props){globalThis.fixtureShadow=props;return null}");
const alert=url("export function useAppAlert(){return {showConfirm:async()=>true}}");
const fetchBoundary=url("export function authedFetch(){throw Error('No generator expected')}");
const syncBoundary=url("export const useReadAloudSync=globalThis.fixtureReadAloudHook");
const {emptySyncState,passageId,observe}=await import(state),{appendCountedReadAloudIntent,optimisticSyncView}=await import(outbox),{countDay}=await import(model);
let box,latest,events=[];
globalThis.fixtureReadAloudHook=function(){
 const [,update]=React.useState(0);
 const view={state:optimisticSyncView(box,emptySyncState()).state,status:"local",conflict:null,pending:box.pending,revision:1,ready:true};
 latest={current:view};
 return {view,latest,mutate:async(intent,retain,day)=>{
  events.push({intent,retain,day});const next=appendCountedReadAloudIntent(box,intent,day);if(next===box)return false;box=next;
  latest.current={...view,state:optimisticSyncView(box,emptySyncState()).state,pending:box.pending};update(x=>x+1);return true;
 },resolve:()=>{},flush:async()=>{},retry:()=>{}};
};
const {default:ReadingAloudDrill}=await import(moduleWith("components/ReadingAloudDrill.tsx",{
 "react":react,"react/jsx-runtime":jsx,"lucide-react":icons,"@/components/CustomSelect":empty,"@/components/ReadAloudShadowing":shadowBoundary,
 "@/lib/shadowingSession":shadow,"@/lib/authedFetch":fetchBoundary,"@/context/AlertContext":alert,"@/lib/readAloudSession":session,
 "@/lib/useReadAloudSync":syncBoundary,"@/lib/readAloudSyncLegacy":legacy,"@/lib/readAloudSyncState":state,"@/lib/readAloudSyncReview":review,"@/lib/routineCountModel":model,
}));
test("mounted Read Aloud entry buttons call the same durable comprehension/full-repeat mutation; shadow completion uses next ordinal",async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;let rendered;
 try{
  const epoch="00000000-0000-4000-8000-000000000001",device="00000000-0000-4000-8000-000000000002";
  const passage={text:"日本語",meaning:"Japanese",vocabulary:[{word:"日本語",reading:"にほんご",meaning:"Japanese"}],questions:[{question:"何語？",answer:"日本語"}]};
  const id=await passageId(passage);
  const initial={...emptySyncState(),active:id,passages:{[id]:{epoch,level:"N4",minutes:2,target:5,completed:0,understood:false,passage,label:"test"}}};
  box={userId:"A",device,nextSeq:1,confirmed:{revision:1,state:initial},pending:[],legacyQueued:true,legacyAcknowledged:true};
  await act(async()=>{rendered=create(React.createElement(ReadingAloudDrill,{userId:"A",onClose:()=>{}}))});
  const button=label=>rendered.root.findAllByType("button").find(b=>b.children.includes(label));
  await act(async()=>{await button("I understand — start reading aloud").props.onClick()});
  assert.equal(events[0].intent.kind,"understood");assert.equal(events[0].day,countDay());
  assert.equal(box.routineReceipts[0].source,"read_aloud_understood");
  await act(async()=>{const onClick=button("Finished reading once").props.onClick;onClick();onClick();await Promise.resolve();await Promise.resolve()});
  assert.equal(events.length,2);assert.equal(events[1].intent.ordinal,1);
  assert.equal(observe(optimisticSyncView(box,emptySyncState()).state).completed,1);
  await act(async()=>{button("Shadowing · sentence by sentence").props.onClick()});
  assert(!button("Finished reading once"));assert(globalThis.fixtureShadow.enabled);
  await act(async()=>{assert.equal(await globalThis.fixtureShadow.onComplete(),true)});
  assert.equal(events[2].intent.ordinal,2);assert.equal(box.routineReceipts.length,3);
  assert.equal(observe(optimisticSyncView(box,emptySyncState()).state).completed,2);
 }finally{if(rendered)await act(async()=>{rendered.unmount()});delete globalThis.IS_REACT_ACT_ENVIRONMENT}
});
