"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {ArrowLeft,BookOpen,Plus,RotateCcw,SkipForward} from "lucide-react";
import TappableText from "@/components/TappableText";
import WordLookupSheet from "@/components/WordLookupSheet";
import {useAppAlert} from "@/context/AlertContext";
import {useWordMining} from "@/hooks/useWordMining";
import {useWordLookup} from "@/hooks/useWordLookup";
import {queuePendingWords} from "@/lib/pendingWords";
import {getJapaneseVoiceAvailability,watchJapaneseVoiceAvailability,type JapaneseVoiceAvailability} from "@/lib/tts";
import {createShadowCursor,advanceShadowCursor,settleShadowPass,restartShadowPass,setShadowLookup,shadowingSentences,shadowFocusTarget,type createShadowSpeech,type ShadowCursor} from "@/lib/shadowingSession";
import type {ReadAloudSession} from "@/lib/readAloudSession";

const primary="rounded-2xl bg-indigo-600 px-4 py-3 text-sm font-black text-white disabled:opacity-40";
export default function ReadAloudShadowing({userId,identity,session,speech,speechState,enabled,isCurrent,onComplete,onExit}:{userId:string;identity:string;session:ReadAloudSession;speech:ReturnType<typeof createShadowSpeech>;speechState:"idle"|"playing"|"unavailable";enabled:boolean;isCurrent:()=>boolean;onComplete:()=>Promise<boolean>;onExit:()=>void}){
  const sentences=useMemo(()=>shadowingSentences(session.passage.text),[session.passage.text]);
  const [cursor,setCursor]=useState(()=>createShadowCursor(sentences.length));
  const cursorRef=useRef(cursor);
  const [rate,setRate]=useState<1|0.75>(1);
  const [voiceAvailability,setVoiceAvailability]=useState<JapaneseVoiceAvailability>("unknown");
  const [statusReady,setStatusReady]=useState(false);
  const [statusError,setStatusError]=useState(false);
  const [message,setMessage]=useState("");
  const [queued,setQueued]=useState<Set<string>>(new Set());
  const [adding,setAdding]=useState(false);
  const dialogRef=useRef<HTMLDivElement|null>(null),backRef=useRef<HTMLButtonElement|null>(null),replayRef=useRef<HTMLButtonElement|null>(null),lookupLayerRef=useRef<HTMLDivElement|null>(null);
  const lookupWasOpen=useRef(false);
  const queuedRef=useRef(new Set<string>()),addingRef=useRef(false),alive=useRef(true),generation=useRef(0);
  const scopeRef=useRef(identity);scopeRef.current=identity;
  const currentRef=useRef(isCurrent);currentRef.current=isCurrent;
  const enabledRef=useRef(enabled);enabledRef.current=enabled;
  const {showAlert}=useAppAlert();
  const mining=useWordMining(userId);
  const {lookup,openLookup,setEditWord,closeLookup}=useWordLookup(userId,true);
  const live=(scope=identity,gen=generation.current)=>alive.current&&scopeRef.current===scope&&generation.current===gen&&enabledRef.current&&currentRef.current();
  const commit=(next:ShadowCursor)=>{cursorRef.current=next;setCursor(next);};
  useEffect(()=>{
    alive.current=true;const gen=++generation.current;const scope=identity;
    // Exactly one full-passage status load per mounted passage/account. No
    // extraction, direct deck add or sentence-by-sentence status fetch.
    setStatusReady(false);setStatusError(false);
    void mining.loadWordStatus(session.passage.text,{strict:true,isCurrent:()=>live(scope,gen)}).then(()=>{if(live(scope,gen))setStatusReady(true);}).catch(()=>{if(live(scope,gen))setStatusError(true);});
    // Parent owns stop on exit, invalidation and unmount; do not interrupt
    // the gesture-started first sentence when React replays mount effects.
    return()=>{alive.current=false;generation.current++;};
  // The parent keys this component by account, passage ID and epoch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[identity,userId,session.passage.text]);
  useEffect(()=>watchJapaneseVoiceAvailability(setVoiceAvailability),[]);
  useEffect(()=>{if(!enabled){closeLookup();commit(setShadowLookup(cursorRef.current,false));}},[enabled]);
  const lookupOpen=!!lookup;
  function focusables(scope:HTMLElement|null):HTMLElement[]{
    if(!scope)return [];
    return Array.from(scope.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])'))
      .filter(el=>el.tabIndex>=0&&el.getClientRects().length>0&&!el.closest('[inert], [aria-hidden="true"]'));
  }
  // Initial focus enters the exclusive Shadowing mode. Word lookup gets its
  // own lane; closing it restores Replay on the same sentence without speech.
  useEffect(()=>{
    if(lookupOpen){
      lookupWasOpen.current=true;
      // Do not summon the mobile keyboard until the learner explicitly edits.
      const controls=focusables(lookupLayerRef.current);
      (controls.find(el=>el.tagName==="BUTTON")??controls[0])?.focus({preventScroll:true});
    }else{
      const replay=replayRef.current;
      (lookupWasOpen.current&&replay&&!replay.disabled?replay:backRef.current)?.focus({preventScroll:true});
      lookupWasOpen.current=false;
    }
  },[lookupOpen]);
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=="Tab"||event.defaultPrevented)return;
      const root=dialogRef.current,active=document.activeElement;
      // AppAlert portals (e.g. failed Add to List) keep their own focus.
      if(!root||!active||!root.contains(active))return;
      const scope=lookupOpen?lookupLayerRef.current:root;
      const elements=focusables(scope),index=elements.indexOf(active as HTMLElement);
      const target=shadowFocusTarget(elements.length,index,event.shiftKey);
      if(target!==null){event.preventDefault();elements[target]?.focus();}
    };
    document.addEventListener("keydown",onKey);
    return()=>document.removeEventListener("keydown",onKey);
  },[lookupOpen,enabled,cursor.phase]);
  function playCurrentSentence(){
    const current=cursorRef.current;if(!live()||current.lookup||current.phase!=="ready"||session.completed>=session.target||!sentences[current.index])return;
    setVoiceAvailability(getJapaneseVoiceAvailability());
    speech.replay(sentences[current.index],rate);
  }
  function replay(){playCurrentSentence();}
  function nextPass(){
    if(!live()||addingRef.current||cursorRef.current.phase!=="complete")return;
    if(session.completed>=session.target){onExit();return;}
    const restarted=restartShadowPass(cursorRef.current);
    commit(restarted);playCurrentSentence();
  }
  async function next(expectedIndex:number){
    if(!live()||addingRef.current||session.completed>=session.target)return;
    const current=cursorRef.current,next=advanceShadowCursor(current,expectedIndex);
    if(next===current)return;
    setMessage("");commit(next);
    if(next.phase==="ready"){playCurrentSentence();return;}
    speech.stop();
    if(next.phase==="finishing"){
      const scope=identity,gen=generation.current;
      let success=false;
      try{success=await onComplete();}catch{}
      if(!live(scope,gen))return;
      commit(settleShadowPass(cursorRef.current,success));
      if(!success)setMessage("Progress was not saved. Review your current practice and try Finish again.");
    }
  }
  function tapWord(word:string,reading:string,e:React.MouseEvent|React.TouchEvent){
    if(!live()||cursorRef.current.phase!=="ready"||cursorRef.current.lookup)return;
    speech.stop();commit(setShadowLookup(cursorRef.current,true));setMessage("");
    openLookup(word,reading,e);
  }
  function dismissLookup(){
    if(!live()||!cursorRef.current.lookup)return;
    speech.stop();closeLookup();commit(setShadowLookup(cursorRef.current,false));
    // Remain at exactly the same sentence; playback requires explicit Replay.
  }
  function leaveShadowing(){
    if(!live()||cursorRef.current.phase==="finishing"||cursorRef.current.lookup)return;
    onExit();
  }
  function changeRate(value:1|0.75){
    if(!live()||addingRef.current||cursorRef.current.phase==="finishing"||cursorRef.current.lookup)return;
    speech.stop();setRate(value);
  }
  async function addWord(raw:string):Promise<boolean>{
    const word=raw.trim(),scope=identity,gen=generation.current;
    if(!word||!live(scope,gen)||!cursorRef.current.lookup||addingRef.current)return false;
    if(queuedRef.current.has(word))return true;
    addingRef.current=true;setAdding(true);setMessage("");
    try{
      await queuePendingWords(userId,[word],()=>live(scope,gen));
      if(!live(scope,gen))return false;
      queuedRef.current.add(word);setQueued(new Set(queuedRef.current));setMessage("Added to your vocabulary list. Review it in Add Cards → Queue.");return true;
    }catch{
      if(live(scope,gen)){const error="Could not confirm the vocabulary list. Existing words were not replaced. Try again.";setMessage(error);void showAlert(error);}
      return false;
    }finally{addingRef.current=false;if(live(scope,gen))setAdding(false);}
  }
  const finished=session.completed>=session.target;
  const disabled=!enabled||cursor.lookup||cursor.phase==="finishing"||adding;
  const active=sentences[cursor.index]??"";
  return <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Read Aloud Shadowing" className="fixed inset-0 z-[260] flex flex-col bg-slate-50">
    <header className="shrink-0 border-b bg-white px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-3">
      <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
        <button ref={backRef} type="button" onClick={leaveShadowing} disabled={cursor.phase==="finishing"||cursor.lookup} aria-label="Return to Read Aloud" className="rounded-xl border p-3 disabled:opacity-40"><ArrowLeft size={20}/></button>
        <div className="flex-1"><p className="text-xs font-black text-indigo-600">シャドーイング</p><h2 className="text-xl font-black text-slate-900">Shadowing</h2><p className="text-xs text-slate-500">{session.completed}/{session.target} full passage reads</p></div>
        <span className="rounded-xl bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700">Sentence {sentences.length?cursor.index+1:0}/{sentences.length}</span>
      </div>
    </header>
    <main className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div className="mx-auto max-w-xl space-y-4">
        <p className="text-sm text-slate-600">Listen once, repeat the sentence aloud, then tap Next when ready. Each new sentence plays once. Replay as often as you need; nothing advances automatically.</p>
        {statusError&&<p className="text-xs text-slate-500">Deck colors could not be verified. Words remain neutral; tap to look up.</p>}
        <article className="rounded-2xl border bg-white p-5 space-y-2">
          <p lang="ja" className="whitespace-pre-wrap break-words text-2xl font-semibold leading-loose text-slate-900"><TappableText text={active} keyPrefix={identity+":"+cursor.index} onWordTap={tapWord} getStatus={statusReady?mining.getVerifiedWordStatus:undefined}/></p>
          {!sentences.length&&<p className="text-sm text-slate-600">No speakable sentence found. Return to Read Aloud to practise the passage.</p>}
          {speechState==="playing"&&<p role="status" className="text-xs text-indigo-600">Trying Japanese playback…</p>}
          {speechState==="unavailable"&&<div role="status" className="text-sm text-amber-700 space-y-1">
            <p>{voiceAvailability==="unsupported"?"This browser does not support device speech.":voiceAvailability==="not-listed"?"Japanese speech is not listed by this browser yet.":voiceAvailability==="unknown"?"Japanese voice is still unavailable or loading.":"Japanese audio did not play."} Tap Replay to try again.</p>
            <p>If Japanese audio still does not play, check your device’s text-to-speech voice settings (on Android: Settings → Accessibility → Text-to-speech output → install Japanese voice data), then reopen Flashkado. You can continue reading silently or use Read Aloud.</p>
          </div>}
        </article>
        {cursor.phase==="complete"&&<div role="status" className="rounded-xl bg-emerald-50 p-4 text-sm font-bold text-emerald-800">One full passage read saved. {finished?"Repeat goal complete!":"Start the next pass when ready."}</div>}
        {message&&<p role="status" className="rounded-xl bg-white p-3 text-xs text-slate-700">{message}</p>}
        <details className="rounded-2xl border bg-white p-4"><summary className="font-bold text-slate-700"><BookOpen size={16} className="inline mr-2"/>Review passage meaning</summary><p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{session.passage.meaning}</p></details>
      </div>
    </main>
    <footer className="shrink-0 border-t bg-white px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-xl space-y-3">
        <div className="flex items-center justify-between gap-3"><span className="text-xs font-bold text-slate-500">Playback speed</span>
          <div className="flex rounded-xl bg-slate-100 p-1">{([1,0.75] as const).map(value=><button type="button" key={value} aria-pressed={rate===value} disabled={disabled} onClick={()=>changeRate(value)} className={"rounded-lg px-3 py-2 text-xs font-bold "+(rate===value?"bg-white text-indigo-700":"text-slate-500")}>{value===1?"Normal":"Slow"}</button>)}</div>
        </div>
        {cursor.phase==="complete"?<button type="button" className={primary+" w-full"} onClick={nextPass} disabled={!enabled}>{finished?"Back to Read Aloud":"Start next pass"}</button>:
        <div className="grid grid-cols-2 gap-3"><button ref={replayRef} type="button" disabled={disabled||!active||finished} onClick={replay} className="rounded-2xl border px-3 py-3 text-sm font-black text-indigo-700 disabled:opacity-40"><RotateCcw size={17} className="inline mr-1"/>Replay</button>
          <button type="button" disabled={disabled||!active||finished} onClick={()=>void next(cursor.index)} className={primary}><SkipForward size={17} className="inline mr-1"/>{cursor.phase==="finishing"?"Saving…":cursor.index===sentences.length-1?"Finish passage":"Next"}</button></div>}
      </div>
    </footer>
    {lookup&&<div ref={lookupLayerRef}><WordLookupSheet lookup={lookup} onClose={dismissLookup} onEditWord={setEditWord} onAdd={addWord} isAdded={word=>queued.has(word)} adding={adding} addLabel="Add to List" addIcon={<Plus size={13}/>} layerClassName={{backdrop:"z-[310]",sheet:"z-[320] bottom-0 left-0 right-0 max-h-[85dvh] overflow-y-auto"}}/></div>}
  </div>;
}
