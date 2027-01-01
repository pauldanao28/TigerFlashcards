"use client";
import {countDay} from "@/lib/routineCountModel";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Check, RotateCcw, X } from "lucide-react";
import CustomSelect from "@/components/CustomSelect";
import ReadAloudShadowing from "@/components/ReadAloudShadowing";
import {createShadowModeGate,createShadowSpeech,shadowingSentences} from "@/lib/shadowingSession";
import {speakSentence,stopSentence} from "@/lib/tts";
import { authedFetch } from "@/lib/authedFetch";
import { useAppAlert } from "@/context/AlertContext";
import { READ_LEVELS, parseReadAloudPassage, READ_ALOUD_SHELF_CAP, readAloudPassageKey, type SavedReadAloud } from "@/lib/readAloudSession";
import { useReadAloudSync } from "@/lib/useReadAloudSync";
import { syncSnapshot } from "@/lib/readAloudSyncLegacy";
import { observe, passageId, legacyOverlapIds, type SyncIntent, type Practice } from "@/lib/readAloudSyncState";
import { reviewAction, conflictPassage } from "@/lib/readAloudSyncReview";

const durations = Array.from({ length: 5 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} min` }));
const repeatOptions = Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} time${i ? "s" : ""}` }));
const primary = "w-full rounded-xl bg-indigo-600 px-4 py-4 text-sm font-bold text-white disabled:opacity-50";
const labels={local:"",syncing:"",synced:"",offline:"Offline",review:"Review needed",error:"Could not update practice. Try again."};
export default function ReadingAloudDrill({ userId, onClose }: { userId: string; onClose: () => void }) {
  const sync=useReadAloudSync(userId),{view}=sync;
  const snapshot=syncSnapshot(view.state),session=snapshot.active,shelf=snapshot.shelf;
  const [showShelf,setShowShelf]=useState(false);
  const [shadowIdentity,setShadowIdentity]=useState<string|null>(null);
  const shadowGate=useRef(createShadowModeGate()).current;
  const modeVersion=shadowGate.version();
  const launcherRef=useRef<HTMLButtonElement|null>(null),closeRef=useRef<HTMLButtonElement|null>(null);
  const normalScrollRef=useRef<HTMLDivElement|null>(null),normalScrollTop=useRef(0),restoreLauncher=useRef(false);
  const normalCurrent=()=>shadowGate.allowsNormal(modeVersion);
  const [shelfMessage,setShelfMessage]=useState("");
  const pending=useRef<AbortController|null>(null);
  const alive=useRef(true),closing=useRef(false),localOps=useRef(new Set<Promise<boolean>>());
  // Own speech above the exclusive child mode: the launcher tap starts audio
  // synchronously, and child mount/StrictMode effect replay cannot cancel it.
  const [shadowSpeechState,setShadowSpeechState]=useState<"idle"|"playing"|"unavailable">("idle");
  const [shadowSpeech]=useState(()=>createShadowSpeech({speak:speakSentence,stop:stopSentence},state=>{if(alive.current)setShadowSpeechState(state);}));
  const shadowSpeechOwner=useRef<string|null>(null);
  function stopShadowSpeech(expected?:string){
    if(shadowSpeechOwner.current===null||(expected!==undefined&&shadowSpeechOwner.current!==expected))return;
    shadowSpeechOwner.current=null;shadowSpeech.stop();
  }
  const [level,setLevel]=useState("N4"),[minutes,setMinutes]=useState(2),[target,setTarget]=useState(5),[topic,setTopic]=useState("");
  const [generating,setGenerating]=useState(false),[error,setError]=useState(""),[showMeaning,setShowMeaning]=useState(false);
  const [generatedRecovery,setGeneratedRecovery]=useState<{id:string;practice:Practice}|null>(null);
  const [resolving,setResolving]=useState(false);
  // Selections belong only to the exact reviewed row and pending intent. A
  // remote revision or another tab replacing this intent clears the choices.
  const reviewKey=JSON.stringify([view.revision,view.blocked]);
  type ReviewSelection={key:string;removals:string[];preference:"local"|"cloud";choices:Record<string,"local"|"cloud">};
  const emptyReview=():ReviewSelection=>({key:reviewKey,removals:[],preference:"cloud",choices:{}});
  const [reviewSelection,setReviewSelection]=useState<ReviewSelection>(emptyReview);
  const currentSelection=reviewSelection.key===reviewKey?reviewSelection:emptyReview();
  const reviewRemovals=currentSelection.removals,reviewPreference=currentSelection.preference,overlapChoices=currentSelection.choices;
  const setReviewRemovals=(fn:(previous:string[])=>string[])=>setReviewSelection(v=>{const next=v.key===reviewKey?v:emptyReview();return {...next,removals:fn(next.removals)};});
  const setReviewPreference=(preference:"local"|"cloud")=>setReviewSelection(v=>({...((v.key===reviewKey)?v:emptyReview()),preference}));
  const chooseOverlap=(id:string,choice:"local"|"cloud")=>setReviewSelection(v=>{const next=v.key===reviewKey?v:emptyReview();return {...next,choices:{...next.choices,[id]:choice}};});
  const {showConfirm}=useAppAlert();
  const ready=view.ready&&!view.blocked&&view.status!=="review"&&(view.status!=="error"||!!view.state.active||view.state.shelf.length>0);
  const activeId=view.state.active;
  const activeEpoch=activeId?view.state.passages[activeId]?.epoch:null;
  const identity=activeId&&activeEpoch?JSON.stringify([userId,activeId,activeEpoch]):null;
  const shadowActive=!!(ready&&session?.understood&&identity&&shadowIdentity===identity);
  useLayoutEffect(()=>{
    if(shadowIdentity&&!shadowActive&&shadowGate.leave(shadowIdentity)){stopShadowSpeech(shadowIdentity);restoreLauncher.current=true;setShadowIdentity(null);}
  },[shadowIdentity,shadowActive,shadowGate]);
  useEffect(()=>{
    if(!shadowActive&&restoreLauncher.current){
      restoreLauncher.current=false;
      if(normalScrollRef.current)normalScrollRef.current.scrollTop=normalScrollTop.current;
      if(launcherRef.current)launcherRef.current.focus({preventScroll:true});else closeRef.current?.focus();
    }
  },[shadowActive]);
  useEffect(()=>{setShowMeaning(false);setTopic("");if(session){setLevel(session.level);setMinutes(session.minutes);setTarget(session.target);}},[activeId]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;pending.current?.abort();pending.current=null;}},[]);
  useLayoutEffect(()=>{
    const hidden=()=>{if(document.visibilityState!=="visible"&&shadowSpeechOwner.current!==null)shadowSpeech.stop();};
    document.addEventListener("visibilitychange",hidden);
    return()=>{alive.current=false;document.removeEventListener("visibilitychange",hidden);stopShadowSpeech();};
  },[]);
  useEffect(()=>{if(!view.ready&&pending.current){pending.current.abort();pending.current=null;setGenerating(false);}},[view.ready]);
  const current=()=>sync.latest.current.state;

  async function mutate(action:SyncIntent,retainConflict=false,flush=false,shadowExpected?:string,routineDay?:string){
    if(!alive.current||!sync.latest.current.ready||closing.current||!(shadowExpected?shadowCurrent(shadowExpected):normalCurrent()))return false;
    try{
      const task=sync.mutate(action,retainConflict,routineDay);localOps.current.add(task);
      let accepted:boolean;try{accepted=await task;}finally{localOps.current.delete(task);}
      if(!alive.current)return false;
      setShelfMessage(accepted?"": "Practice changed or shelf is full. Review the latest progress before continuing.");
      if(accepted&&flush)void sync.flush();
      return accepted;
    }catch{if(alive.current)setShelfMessage("Device storage unavailable. No save was confirmed.");return false;}
  }
  async function saveToShelf(){
    const state=current(),id=state.active,p=id?state.passages[id]:null;
    if(!id||!p||!ready||!normalCurrent())return;
    const tombstone=state.tombstones[id]??null;
    if(tombstone&&!await showConfirm("This passage was previously removed. Save it to your shelf again?",{confirmLabel:"Save again"}))return;
    if(await mutate({kind:"save",id,epoch:p.epoch,label:topic||p.label,observedTombstone:tombstone,practice:p})){
      setShelfMessage("Added to your shelf.");
    }
  }
  async function resumeSaved(entry:SavedReadAloud){
    if(!ready||pending.current||!normalCurrent())return;
    const state=current(),id=await passageId(entry.session.passage),p=state.passages[id],expected=observe(state);
    if(!normalCurrent())return;
    if(!p||!state.shelf.includes(id))return;
    if(expected&&expected.id!==id&&!await showConfirm(expected.saved?"Switch to this saved passage? Your current passage stays on the shelf.":"Switch to this saved passage? Your current unsaved passage will be replaced. Save it first to keep it.",{confirmLabel:"Switch passage"}))return;
    if(await mutate({kind:"switch",expected,id,epoch:p.epoch},false,true)){setShowMeaning(false);setShowShelf(false);setError("");}
  }
  async function deleteSaved(entry:SavedReadAloud){
    if(!ready||!normalCurrent())return;
    const state=current(),id=await passageId(entry.session.passage),observed=observe(state,id);
    if(!normalCurrent())return;
    if(!observed?.saved)return;
    if(!await showConfirm("Remove this saved passage from the shelf? Active practice, if any, stays unchanged.",{confirmLabel:"Remove",danger:true}))return;
    await mutate({kind:"remove",observed,tombstone:crypto.randomUUID(),nextEpoch:crypto.randomUUID()},false,true);
  }
  async function generate(){
    if(!ready||current().active||pending.current||closing.current||generatedRecovery||!normalCurrent())return;
    const controller=new AbortController();pending.current=controller;setGenerating(true);setError("");
    try{
      const response=await authedFetch("/api/reader/generate",{method:"POST",body:JSON.stringify({mode:"read-aloud",level,minutes,topic,expectedUserId:userId}),signal:controller.signal});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||"Couldn't generate passage.");
      const passage=parseReadAloudPassage(result);if(!passage)throw Error("The passage was incomplete. Please try again.");
      const id=await passageId(passage);
      if(pending.current!==controller||controller.signal.aborted||!alive.current)return;
      const practice:Practice={epoch:crypto.randomUUID(),level,minutes,target,completed:0,understood:false,passage,label:topic.trim()||passage.text.slice(0,48)};
      // Keep this generated draft even if another device/tab changed active.
      if(!await mutate({kind:"new",expected:null,id,practice},true,true)&&alive.current)setGeneratedRecovery({id,practice});
    }catch(e){if(!controller.signal.aborted&&alive.current)setError(e instanceof Error?e.message:"Couldn't generate passage.");}
    finally{if(pending.current===controller){pending.current=null;setGenerating(false);}}
  }
  async function newPassage(){
    if(!ready||pending.current||!normalCurrent())return;
    const expected=observe(current());if(!expected)return;
    if(!await showConfirm(expected.saved?"Start a new passage? The current passage stays on your shelf.":"Start a new passage? This replaces your unsaved current passage and progress. Save it first to keep it.",{confirmLabel:"New passage",danger:true}))return;
    if(await mutate({kind:"stop",expected},false,true)){setShowMeaning(false);setError("");}
  }
  async function restart(){
    const observed=observe(current());if(!ready||!observed||!normalCurrent())return;
    if(!await showConfirm("Restart the repeat counter for this passage? The text, notes and target stay the same.",{confirmLabel:"Restart counter"}))return;
    await mutate({kind:"restart",observed,nextEpoch:crypto.randomUUID()},false,true);
  }
  const completionBusy=useRef(false);
  async function understood(){
    const p=observe(current());if(!p||p.understood||!ready||!normalCurrent()||completionBusy.current)return;
    completionBusy.current=true;const day=countDay();
    try{if(await mutate({kind:"understood",id:p.id,epoch:p.epoch},false,false,undefined,day))setShowMeaning(false);}
    finally{completionBusy.current=false;}
  }
  async function completeRepeat(shadowExpected?:string){
    const p=observe(current());
    if(completionBusy.current||!p||!ready||!p.understood||p.completed>=p.target||!(shadowExpected?shadowCurrent(shadowExpected):normalCurrent()))return false;
    completionBusy.current=true;
    const day=countDay();
    try{
      return await mutate({kind:"repeat",id:p.id,epoch:p.epoch,ordinal:p.completed+1},false,false,shadowExpected,day);
    }finally{completionBusy.current=false;}
  }
  function repeat(){void completeRepeat();}
  function shadowCurrent(expected:string){
    const latest=sync.latest.current,p=observe(latest.state);
    return shadowGate.allowsShadow(expected,modeVersion)&&alive.current&&!closing.current&&latest.ready&&!latest.blocked&&latest.status!=="review"&&!!p&&p.understood&&JSON.stringify([userId,p.id,p.epoch])===expected;
  }
  async function completeShadowPass(expected:string){
    // Both normal and Shadowing full-pass completion use this same identity.
    return completeRepeat(expected);
  }
  function changeTarget(value:string){if(!normalCurrent())return;const p=observe(current()),amount=Number(value);if(p&&ready)void mutate({kind:"target",id:p.id,epoch:p.epoch,target:amount});else setTarget(amount);}
  async function close(){
    if(closing.current||generating||!normalCurrent())return;
    if(generatedRecovery&&!await showConfirm("This new passage could not be saved locally. Close and discard the unsaved draft?",{confirmLabel:"Discard unsaved draft",danger:true}))return;
    if(!normalCurrent())return;
    closing.current=true;
    await Promise.allSettled([...localOps.current]);
    if(sync.latest.current.pending.length)await Promise.race([sync.flush(),new Promise(resolve=>setTimeout(resolve,500))]).catch(()=>{});
    if(alive.current)onClose();
  }
  async function resolveConflict(discard:boolean){
    const reviewed=view,op=reviewed.blocked;if(!op||resolving||!normalCurrent())return;
    const latest=sync.latest.current;
    if(latest.revision!==reviewed.revision||JSON.stringify(latest.blocked)!==JSON.stringify(op)){setShelfMessage("Account practice changed. Review the latest version first.");return;}
    const replacement=discard?{kind:"discard" as const}:reviewAction(reviewed.state,op,reviewRemovals,reviewPreference,overlapChoices,reviewed.revision);
    if(!replacement){setShelfMessage("This change still conflicts. Choose a different resolution or keep the local backup.");return;}
    const reviewedIntent=op.intent.kind==="review"?op.intent.action:op.intent;
    const active=observe(reviewed.state);
    const replacing=reviewedIntent.kind==="new"||reviewedIntent.kind==="import"&&reviewPreference==="local"||reviewedIntent.kind==="switch"||reviewedIntent.kind==="stop";
    const tombstone=reviewedIntent.kind==="save"&&!!reviewed.state.tombstones[reviewedIntent.id];
    const prompt=discard?"Discard this pending change? A recovery copy remains on this device.":`Apply this reviewed change to the account?${replacing&&active&&!active.saved?" Your current unsaved passage will be replaced.":""}${tombstone?" This passage was previously removed; you are explicitly saving it again.":""}${reviewRemovals.length?" The selected saved passages will be removed.":""} The change applies only if your practice still matches the reviewed state.`;
    if(!await showConfirm(prompt,{confirmLabel:discard?"Discard pending change":"Apply reviewed change",danger:true}))return;
    if(!normalCurrent())return;
    setResolving(true);
    try{await sync.resolve(op,replacement);if(alive.current)setShelfMessage("");}
    catch{if(alive.current)setShelfMessage("Practice changed while reviewing. Please try again.");}
    finally{if(alive.current)setResolving(false);}
  }
  function enterShadowing(){
    if(!identity||!normalCurrent()||!ready||!session?.understood||session.completed>=session.target||pending.current||generating||closing.current||localOps.current.size||resolving||generatedRecovery)return;
    const latest=sync.latest.current,p=observe(latest.state);
    if(!latest.ready||latest.blocked||latest.status==="review"||!p||!p.understood||p.completed>=p.target||JSON.stringify([userId,p.id,p.epoch])!==identity)return;
    if(latest.state.passages[p.id]?.passage.text!==session.passage.text||!shadowGate.enter(identity))return;
    normalScrollTop.current=normalScrollRef.current?.scrollTop??0;
    shadowSpeechOwner.current=identity;
    const first=shadowingSentences(session.passage.text)[0];
    // iOS only permits speechSynthesis.speak during the original user gesture.
    // Never defer this to an effect, promise, or voiceschanged callback.
    if(first)shadowSpeech.replay(first,1);
    setShadowIdentity(identity);
  }
  function exitShadowing(expected:string){
    if(!shadowGate.allowsShadow(expected,modeVersion)||!shadowGate.leave(expected))return;
    stopShadowSpeech(expected);restoreLauncher.current=true;setShadowIdentity(null);
  }
  const finished=!!session&&session.completed>=session.target;
  const learning=!!session&&(!session.understood||showMeaning);
  const savedActive=!!activeId&&view.state.shelf.includes(activeId);
  const conflictDraft=view.blocked?conflictPassage(view.blocked):null;
  const conflictIntent=view.blocked?.intent.kind==="review"?view.blocked.intent.action:view.blocked?.intent;
  const conflictKind=conflictIntent?.kind;
  const overlapIds=conflictIntent?.kind==="import"?legacyOverlapIds(view.state,conflictIntent.state):[];
  // Exclusive mode: underlying normal controls are not present in the DOM,
  // so keyboard or pointer input cannot reach them during a shadowing pass.
  if(shadowActive&&session&&identity)return <ReadAloudShadowing key={identity} userId={userId} identity={identity} session={session} speech={shadowSpeech} speechState={shadowSpeechState} enabled={ready} isCurrent={()=>shadowCurrent(identity)} onComplete={()=>completeShadowPass(identity)} onExit={()=>exitShadowing(identity)}/>;
  return <div ref={normalScrollRef} className="fixed inset-0 z-[250] overflow-y-auto bg-slate-50">
    <div className="mx-auto max-w-xl px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <header className="flex items-center justify-between">
        <div><p className="text-xs font-black text-indigo-600">音読練習</p><h2 className="text-2xl font-black text-slate-900">Read Aloud &amp; Shadowing</h2></div>
        <button ref={closeRef} type="button" onClick={()=>void close()} disabled={generating} aria-label="Close reading drill" className="rounded-xl border bg-white p-3 disabled:opacity-50"><X size={20}/></button>
      </header>
      {(!view.ready||view.status==="error"||view.status==="offline"||view.status==="review")&&<div className="mt-3 flex items-center justify-between gap-2 rounded-xl border bg-white px-3 py-2 text-xs">
        <span role="status" className={view.status==="error"||view.status==="review"?"text-amber-700":"text-slate-600"}>{!view.ready&&view.status!=="error"?"Opening saved practice…":view.status==="error"&&view.conflict?.includes("Local storage unavailable")?"Could not save. Free browser storage and try again.":labels[view.status]}</span>
        {(view.status==="error"||view.status==="offline")&&<button type="button" onClick={sync.retry} className="font-bold text-indigo-700">Try again</button>}
      </div>}
      {generatedRecovery&&<section className="mt-3 rounded-xl border border-amber-200 bg-white p-3"><p className="text-sm font-bold text-amber-700">New passage not saved yet</p><p lang="ja" className="mt-2 whitespace-pre-wrap break-words text-sm">{generatedRecovery.practice.passage.text}</p><button type="button" className="mt-2 rounded-xl bg-indigo-600 px-3 py-2 text-sm font-bold text-white" onClick={async()=>{if(await mutate({kind:"new",expected:null,...generatedRecovery},true,true))setGeneratedRecovery(null);}}>Try saving again</button></section>}
      {view.status==="review"&&view.conflict&&<p role="alert" className="mt-2 text-sm text-amber-700">{view.conflict}</p>}
      {view.blocked&&<section className="mt-4 space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4" aria-label="Review pending practice change">
        <h3 className="font-black text-slate-900">Review pending change</h3>
        <p className="text-sm text-slate-700">Your account has a different or newer practice. Nothing has been silently replaced. Review the current passage below and the pending change here.</p>
        {conflictDraft&&<details className="rounded-xl border bg-white p-3"><summary className="font-bold">Pending passage · {conflictDraft.completed}/{conflictDraft.target} reads</summary><p lang="ja" className="mt-2 whitespace-pre-wrap break-words text-sm">{conflictDraft.passage.text}</p><p className="mt-2 whitespace-pre-wrap break-words text-xs text-slate-600">{conflictDraft.passage.meaning}</p></details>}
        {conflictIntent?.kind==="import"&&conflictIntent.state.shelf.length>0&&<details className="rounded-xl border bg-white p-3"><summary className="font-bold">Local saved passages ({conflictIntent.state.shelf.length})</summary>{conflictIntent.state.shelf.map(id=><p key={id} className="mt-2 text-sm">{conflictIntent.state.passages[id].label} · {conflictIntent.state.passages[id].completed}/{conflictIntent.state.passages[id].target} reads</p>)}</details>}
        {conflictIntent?.kind==="import"&&overlapIds.length>0&&<section className="space-y-3">
          <p className="text-sm font-bold text-amber-900">Choose the practice version for each matching passage</p>
          <p className="text-xs text-slate-700">Local progress could be from before an account restart. Counts, goal and understanding are not combined automatically. Your original device backup remains.</p>
          {overlapIds.map(id=>{const local=conflictIntent.state.passages[id],cloud=view.state.passages[id];return <fieldset className="space-y-2 rounded-xl border bg-white p-3 text-sm" key={id}>
            <legend className="font-bold">{cloud.label}</legend>
            <label className="flex items-start gap-2"><input type="radio" name={"legacy-"+id} checked={overlapChoices[id]==="cloud"} onChange={()=>chooseOverlap(id,"cloud")}/><span>Keep account: {cloud.completed}/{cloud.target} reads · {cloud.understood?"Understood":"Not yet understood"}</span></label>
            <label className="flex items-start gap-2"><input type="radio" name={"legacy-"+id} checked={overlapChoices[id]==="local"} onChange={()=>chooseOverlap(id,"local")}/><span>Use device: {local.completed}/{local.target} reads · {local.understood?"Understood":"Not yet understood"}</span></label>
            {local.epoch!==cloud.epoch&&<p className="text-xs text-amber-800">Practice history differs; the account may have been restarted.</p>}
          </fieldset>;})}
        </section>}
        {conflictIntent?.kind==="import"&&view.state.active&&conflictIntent.state.active&&view.state.active!==conflictIntent.state.active&&<fieldset className="space-y-2 text-sm"><legend className="font-bold">Which active practice should remain?</legend><label className="block"><input type="radio" checked={reviewPreference==="cloud"} onChange={()=>setReviewPreference("cloud")}/> Keep the current account practice (local backup retained)</label><label className="block"><input type="radio" checked={reviewPreference==="local"} onChange={()=>setReviewPreference("local")}/> Use the local active practice (replaces current unsaved draft)</label></fieldset>}
        {(conflictKind==="save"||conflictKind==="import")&&view.state.shelf.length>0&&<fieldset className="space-y-2 text-sm"><legend className="font-bold">If the shelf is full, select passages to explicitly remove</legend>{view.state.shelf.map(id=><label key={id} className="flex gap-2"><input type="checkbox" checked={reviewRemovals.includes(id)} onChange={e=>setReviewRemovals(v=>e.target.checked?[...v,id]:v.filter(x=>x!==id))}/><span>{view.state.passages[id].label} · {view.state.passages[id].completed}/{view.state.passages[id].target}</span></label>)}</fieldset>}
        <div className="flex flex-wrap gap-2"><button type="button" disabled={resolving||overlapIds.some(id=>!overlapChoices[id])} onClick={()=>void resolveConflict(false)} className="rounded-xl bg-indigo-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">Apply reviewed change</button><button type="button" disabled={resolving} onClick={()=>void resolveConflict(true)} className="rounded-xl border bg-white px-3 py-2 text-sm font-bold text-rose-700 disabled:opacity-50">Discard pending change</button></div>
      </section>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" aria-expanded={showShelf} disabled={generating} onClick={() => {setShowShelf(value => !value);setShelfMessage("");}} className="rounded-xl border bg-white px-3 py-2 text-sm font-bold text-indigo-700 disabled:opacity-50">
          Saved passages ({shelf ? shelf.entries.length + "/" + READ_ALOUD_SHELF_CAP : "unavailable"})
        </button>
        {session && <button type="button" onClick={saveToShelf} disabled={!ready || !shelf || savedActive} className="rounded-xl border bg-white px-3 py-2 text-sm font-bold text-indigo-700 disabled:opacity-50">
          {savedActive ? "Saved to shelf" : "Save to shelf"}
        </button>}
      </div>
      {showShelf && <section className="mt-3 space-y-2 rounded-2xl border bg-white p-4" aria-label="Saved Read Aloud passages">
        <p className="text-xs text-slate-500">Resume saved passages without generating again.</p>
        {!shelf ? <p role="alert" className="text-sm text-amber-700">Saved passages cannot be read. Existing storage has not been replaced.</p> :
          shelf.entries.length === 0 ? <p className="text-sm text-slate-500">No saved passages yet. Save a passage you want to practise again.</p> :
          shelf.entries.map(entry => <div key={readAloudPassageKey(entry.session)} className="flex items-center gap-2 rounded-xl border p-3">
            <button type="button" disabled={!ready} onClick={() => void resumeSaved(entry)} className="min-w-0 flex-1 text-left">
              <p className="truncate text-sm font-bold text-slate-800">{entry.label}</p>
              <p className="text-xs text-slate-500">{entry.session.level} · ~{entry.session.minutes} min · {entry.session.completed}/{entry.session.target} reads</p>
              
            </button>
            <button type="button" disabled={!ready} onClick={() => void deleteSaved(entry)} aria-label={"Remove saved passage " + entry.label} className="rounded-lg border px-2 py-1 text-xs text-rose-700">Remove</button>
          </div>)}
      </section>}
      {shelfMessage && <p role="status" className="mt-2 text-xs text-slate-600">{shelfMessage}</p>}
      {!session ? <section className="mt-7 space-y-4 rounded-2xl border bg-white p-5">
        <p className="text-sm text-slate-600">Understand one everyday Japanese passage, then read it aloud or practise Shadowing by listening and repeating sentence by sentence. No microphone needed.</p>
        <fieldset disabled={generating||!ready} className="space-y-4 disabled:opacity-70">
          <CustomSelect label="Difficulty" value={level} onChange={setLevel} options={READ_LEVELS.map(value => ({value, label: value}))}/>
          <CustomSelect label="Approximate passage length" value={String(minutes)} onChange={value => setMinutes(Number(value))} options={durations}/>
          <CustomSelect label="Repeat goal" value={String(target)} onChange={changeTarget} options={repeatOptions}/>
          <label className="block text-xs font-bold text-slate-700">Topic (optional)
            <input value={topic} onChange={e => setTopic(e.target.value)} maxLength={100} placeholder="e.g. lunch with a friend" className="mt-2 w-full rounded-xl border border-slate-200 p-3 text-sm"/>
          </label>
          <button type="button" onClick={generate} className={primary} disabled={generating||!ready||!!generatedRecovery}>{generating ? "Generating passage…" : "Generate passage"}</button>
        </fieldset>
        {generating && <p role="status" className="text-xs text-slate-500">Preparing one passage and its study notes. Keep this open.</p>}
      </section> : <div className="mt-6 space-y-4">
        <div className="rounded-2xl border bg-white p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-500">
            <span>{session.level} · ~{session.minutes} min</span>
            <span>{session.understood ? "2. Read aloud" : "1. Understand first"}</span>
          </div>
          <div aria-live="polite" className="text-sm font-bold text-indigo-700">{session.completed} / {session.target} completed</div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-200"><div className="h-full bg-indigo-500" style={{ width: `${session.completed / session.target * 100}%` }}/></div>
          <CustomSelect label="Repeat goal" value={String(session.target)} onChange={value=>{if(ready)changeTarget(value);}} options={repeatOptions.filter(option => Number(option.value) >= session.completed)}/>
        </div>
        <article className="rounded-2xl border bg-white p-5">
          <p className="mb-3 text-xs font-black uppercase tracking-widest text-slate-500">Your passage</p>
          <p lang="ja" className="whitespace-pre-wrap break-words text-lg font-semibold leading-loose text-slate-900">{session.passage.text}</p>
        </article>
        {learning && <section className="rounded-2xl border bg-white p-5 space-y-5">
          <div><h3 className="font-black text-slate-900">Full meaning</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{session.passage.meaning}</p></div>
          <div><h3 className="font-black text-slate-900">Useful vocabulary</h3><ul className="mt-2 space-y-2 text-sm text-slate-700">{session.passage.vocabulary.map((v, i) => <li key={i}><strong lang="ja">{v.word}</strong> <span lang="ja" className="text-indigo-700">({v.reading})</span> · {v.meaning}</li>)}</ul></div>
          <div><h3 className="font-black text-slate-900">Check your understanding</h3><p className="mt-1 text-xs text-slate-500">Answer in your head, then reveal the answer.</p>{session.passage.questions.map((q, i) => <details key={i} className="mt-2 rounded-xl border p-3 text-sm"><summary className="cursor-pointer font-semibold text-slate-800">{q.question}</summary><p className="mt-2 leading-relaxed text-slate-700">{q.answer}</p></details>)}</div>
          {!session.understood && <button type="button" onClick={understood} className={primary} disabled={!ready}>I understand — start reading aloud</button>}
        </section>}
        {session.understood && <section className="space-y-3 rounded-2xl border bg-white p-5">
          {finished ? <div role="status" className="text-center"><Check className="mx-auto text-emerald-600"/><h3 className="font-black text-slate-900">Repeat goal complete!</h3><p className="text-sm text-slate-600">Great work. You can increase your goal or restart the same passage.</p><button type="button" onClick={restart} disabled={!ready} className="mt-3 rounded-xl border px-3 py-2 text-sm font-bold text-indigo-700">Restart counter</button></div> : <>
            <p className="text-sm text-slate-600">Read the entire passage aloud, then tap once when finished. Repeat the same passage.</p>
            <button type="button" onClick={repeat} className={primary} disabled={!ready}>Finished reading once</button>
            <button ref={launcherRef} type="button" onClick={enterShadowing} disabled={!ready||!identity||generating||resolving} className="w-full rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm font-bold text-indigo-700 disabled:opacity-40">Shadowing · sentence by sentence</button>
          </>}
          <button type="button" onClick={() => setShowMeaning(v => !v)} className="w-full rounded-xl border p-3 text-sm font-bold text-indigo-700"><BookOpen size={16} className="inline mr-2"/>{showMeaning ? "Hide study notes" : "Review meaning and vocabulary"}</button>
        </section>}
        <button type="button" disabled={!ready} onClick={newPassage} className="w-full rounded-xl border bg-white p-3 text-sm font-bold text-slate-700"><RotateCcw size={16} className="inline mr-2"/>New passage</button>
        <p className="text-xs text-slate-500">Save to shelf to revisit this passage after starting another.</p>
      </div>}

      {error && <p role="alert" className="mt-4 text-sm text-rose-700">{error}</p>}
    </div>
  </div>;
}
