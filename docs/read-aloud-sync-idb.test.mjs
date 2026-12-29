// Isolated real Chromium/IndexedDB fixture. No live API or auth credentials.
// Run from repository root: node docs/read-aloud-sync-idb.test.mjs
import {createServer} from "node:http";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {stripTypeScriptTypes} from "node:module";
import assert from "node:assert/strict";
const modules=["readAloudSession","readAloudSyncState","readAloudSyncLegacy","readAloudSyncTransport","readAloudSyncOutbox","readAloudSyncCoordinator"];
const scripts=new Map(modules.map(name=>["/"+name+".js",stripTypeScriptTypes(readFileSync("src/lib/"+name+".ts","utf8")).replace(/from "\.\/([^"]+)"/g,'from "./$1.js"')]));
const worker=`<script type="module">
import {mutateOutbox,appendIntent} from "/readAloudSyncOutbox.js";
window.addEventListener("message",async event=>{
 if(event.origin!==location.origin)return;
 const {userId,intent,count}=event.data;
 try{for(let n=0;n<count;n++)await mutateOutbox(userId,x=>appendIntent(x,intent));parent.postMessage({done:true},location.origin);}
 catch(e){parent.postMessage({error:String(e)},location.origin);}
});
parent.postMessage({ready:true},location.origin);
</script>`;
const main=`<script type="module">
import {mutateOutbox,appendIntent} from "/readAloudSyncOutbox.js";
import {emptySyncState,passageId} from "/readAloudSyncState.js";
import {createReadAloudCoordinator} from "/readAloudSyncCoordinator.js";
const check=(x,msg)=>{if(!x)throw Error(msg)};
try{
 const account="account-a",other="account-b",state=emptySyncState(),epoch=crypto.randomUUID(),passage={text:"文章",meaning:"Meaning",vocabulary:[{word:"文章",reading:"ぶんしょう",meaning:"sentence"}],questions:[{question:"Question",answer:"Answer"}]};
 const id=await passageId(passage);state.active=id;state.passages[id]={epoch,level:"N3",minutes:3,target:10,completed:0,understood:true,label:"Practice",passage};
 await mutateOutbox(account,x=>({...x,confirmed:{revision:1,state},legacyQueued:true,legacyAcknowledged:true,lastReadAt:Date.now()}));
 const workers=Array.from({length:2},()=>document.createElement("iframe")),intent={kind:"repeat",id,epoch};
 await Promise.all(workers.map(frame=>new Promise((resolve,reject)=>{
  const listener=e=>{if(e.source!==frame.contentWindow||e.origin!==location.origin)return;if(e.data.error){window.removeEventListener("message",listener);reject(Error(e.data.error));}
    else if(e.data.ready)frame.contentWindow.postMessage({userId:account,intent,count:5},location.origin);
    else if(e.data.done){window.removeEventListener("message",listener);resolve();}};
  window.addEventListener("message",listener);frame.src="/worker.html";document.body.append(frame);
 })));
 const pending=await mutateOutbox(account,x=>x);
 check(pending.pending.length===10,"Lost concurrent local intent");
 check(pending.nextSeq===11&&pending.pending.every((op,i)=>op.seq===i+1&&op.device===pending.device),"Device sequence is not contiguous");
 const isolated=await mutateOutbox(other,x=>x);check(isolated.pending.length===0&&isolated.device!==pending.device,"Cross-account leakage");
 let online=false,live=true,writes=0,reads=0,remote={revision:1,state},last;
 const api={read:async()=>{reads++;return {...remote,schema_version:1}},insert:async()=>{throw Error("unexpected insert")},update:async(revision,next)=>{writes++;remote={revision:revision+1,state:next};return remote.revision}};
 const config={userId:account,api,local:fn=>mutateOutbox(account,fn),isCurrent:()=>live,online:()=>online,onState:(s,status)=>last={s,status}};
 const offline=createReadAloudCoordinator(config);await offline.refresh(true);check(writes===0&&last.status==="offline","Offline sync wrote unexpectedly");offline.close();
 const reopened=createReadAloudCoordinator(config);online=true;await reopened.refresh(true);
 check(writes===1&&reads===0&&remote.state.passages[id].completed===10,"Expected one batched CAS and all ten repeats");
 check((await mutateOutbox(account,x=>x)).pending.length===0,"Verified writes not acknowledged");
 live=false;await reopened.refresh(true);check(writes===1,"Revoked account dispatched");reopened.close();
 await fetch("/done",{method:"POST",body:JSON.stringify({ok:true,checks:6})});
}catch(e){await fetch("/done",{method:"POST",body:JSON.stringify({ok:false,error:String(e)})});}
</script>`;
let done;const result=new Promise(resolve=>done=resolve);
const server=createServer((req,res)=>{
 if(req.url==="/done"&&req.method==="POST"){let data="";req.on("data",c=>data+=c);req.on("end",()=>{res.end("ok");done(JSON.parse(data));});return;}
 if(scripts.has(req.url)){res.setHeader("Content-Type","text/javascript");res.end(scripts.get(req.url));return;}
 res.setHeader("Content-Type","text/html");res.end(req.url==="/worker.html"?worker:"<!doctype html><body>"+main+"</body>");
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const profile=mkdtempSync(join(tmpdir(),"flash-idb-synthetic-"));
const browser=spawn(process.env.CHROMIUM_BIN??"chromium",["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--disable-background-networking","--no-first-run","--disable-component-update","--disable-sync","--user-data-dir="+profile,"http://127.0.0.1:"+server.address().port],{stdio:"ignore"});
let timer;
try{
  const outcome=await Promise.race([result,new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:false,error:"Browser fixture timed out"}),30000);}),new Promise(resolve=>browser.on("error",e=>resolve({ok:false,error:String(e)})))]);
  assert.equal(outcome.ok,true,outcome.error);console.log("Real Chromium IndexedDB multi-context + offline/reopen/account isolation: PASS",outcome.checks,"checks");
}finally{clearTimeout(timer);browser.kill("SIGTERM");await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});try{rmSync(profile,{recursive:true,force:true});}catch{}}
