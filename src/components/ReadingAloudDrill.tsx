"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, RotateCcw, X } from "lucide-react";
import CustomSelect from "@/components/CustomSelect";
import { authedFetch } from "@/lib/authedFetch";
import { useAppAlert } from "@/context/AlertContext";
import { READ_LEVELS, parseReadAloudPassage, parseReadAloudSession,
  readAloudKey, readAloudShelfKey, parseReadAloudShelf, READ_ALOUD_SHELF_CAP,
  readAloudPassageKey, readAloudSnapshot, mutateReadAloudStorage, readAloudMutationLock,
  type ReadAloudShelf, type SavedReadAloud, type ReadAloudSession, type ReadAloudSnapshot, type ShelfMutation } from "@/lib/readAloudSession";

const durations = Array.from({ length: 5 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} min` }));
const repeatOptions = Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} time${i ? "s" : ""}` }));
const primary = "w-full rounded-xl bg-indigo-600 px-4 py-4 text-sm font-bold text-white disabled:opacity-50";

export default function ReadingAloudDrill({ userId, onClose }: { userId: string; onClose: () => void }) {
  const key = readAloudKey(userId);
  const [session, setSession] = useState<ReadAloudSession | null>(() => {
    try { return parseReadAloudSession(window.localStorage.getItem(key)); } catch { return null; }
  });
  const current = useRef(session);
  const shelfKey = readAloudShelfKey(userId);
  const [shelf, setShelf] = useState<ReadAloudShelf | null>(() => {
    try { return parseReadAloudShelf(window.localStorage.getItem(shelfKey)); } catch { return null; }
  });
  const [showShelf, setShowShelf] = useState(false);
  const [shelfMessage, setShelfMessage] = useState("");
  const pending = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const mountGeneration = useRef(0);
  const [level, setLevel] = useState(session?.level ?? "N4");
  const [minutes, setMinutes] = useState(session?.minutes ?? 2);
  const [target, setTarget] = useState(session?.target ?? 5);
  const [topic, setTopic] = useState("");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [storageWarning, setStorageWarning] = useState(false);
  const [showMeaning, setShowMeaning] = useState(false);
  const { showConfirm } = useAppAlert();

  function applySnapshot(snapshot:ReadAloudSnapshot,preserveTopic=false) {
    if(!snapshot.readable){setStorageWarning(true);return;}
    const before=current.current, next=snapshot.active;
    const changedPassage=(!before)!==(!next)||!!before&&!!next&&readAloudPassageKey(before)!==readAloudPassageKey(next);
    current.current=next;
    setSession(next);
    setShelf(snapshot.shelf);
    if(next){setLevel(next.level);setMinutes(next.minutes);setTarget(next.target);}
    if(changedPassage){setShowMeaning(false);if(!preserveTopic)setTopic("");}
  }

  function syncFromDevice():ReadAloudSnapshot {
    let snapshot:ReadAloudSnapshot;
    try{snapshot=readAloudSnapshot(window.localStorage,userId);}
    catch{snapshot={active:null,shelf:null,readable:false};}
    if(alive.current)applySnapshot(snapshot);
    return snapshot;
  }

  useEffect(() => {
    alive.current=true;
    mountGeneration.current++;
    // Listen to both account-specific keys. Re-read BOTH so stale storage-event
    // payloads cannot overwrite a more recent mutation from another tab.
    const onStorage=(event:StorageEvent)=>{
      if(event.key===null||event.key===key||event.key===shelfKey)syncFromDevice();
    };
    const onVisible=()=>{if(document.visibilityState==="visible")syncFromDevice();};
    window.addEventListener("storage",onStorage);
    document.addEventListener("visibilitychange",onVisible);
    syncFromDevice();
    return ()=>{
      alive.current=false;mountGeneration.current++;
      pending.current?.abort();pending.current=null;
      window.removeEventListener("storage",onStorage);
      document.removeEventListener("visibilitychange",onVisible);
    };
  // This component is keyed by userId; refs/state never cross accounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key,shelfKey]);

  async function mutate(action:ShelfMutation) {
    const generation=mountGeneration.current;
    const live=()=>alive.current&&generation===mountGeneration.current;
    const apply=()=>live()?mutateReadAloudStorage(window.localStorage,userId,action,Date.now()):null;
    try {
      // A Web Lock serializes simultaneous tabs on supporting browsers; the
      // fallback still re-reads storage immediately before every scoped mutation.
      const result=typeof navigator.locks?.request==="function"
        ? await navigator.locks.request(readAloudMutationLock(userId),apply)
        : apply();
      if(!live()||!result)return null;
      // A later lock holder may already have committed; use latest device data.
      const latest=readAloudSnapshot(window.localStorage,userId);
      const observed=latest.readable?latest:result.snapshot;
      applySnapshot(observed,action.kind==="generated"&&result.status==="ok"&&observed.active!==null&&readAloudPassageKey(observed.active)===readAloudPassageKey(action.session));
      if(result.status==="storage-error"){
        setStorageWarning(true);
        setShelfMessage("Device storage unavailable or saved passages unreadable. No save was confirmed.");
      } else if(result.status==="changed"){
        setShelfMessage("Practice changed in another tab. Latest progress loaded; please review before continuing.");
      } else if(result.status==="missing"){
        setShelfMessage("That passage was removed in another tab.");
      } else if(result.status==="full"){
        setShowShelf(true);
        setShelfMessage("Shelf is full. Remove a passage you choose before saving another.");
      } else {
        setStorageWarning(false);setShelfMessage("");
      }
      return result.status;
    } catch {
      if(live()){setStorageWarning(true);setShelfMessage("Device storage unavailable. No save was confirmed.");}
      return null;
    }
  }

  async function saveToShelf() {
    const active=current.current;
    if(!active)return;
    if(await mutate({kind:"save",session:active,label:topic})==="ok"&&alive.current)setShelfMessage("Saved on this device.");
  }

  async function resumeSaved(entry: SavedReadAloud) {
    if(pending.current)return;
    const snapshot=syncFromDevice(),active=snapshot.active;
    if(!snapshot.readable)return;
    const passageKey=readAloudPassageKey(entry.session);
    const expectedSaved=!!active&&!!snapshot.shelf?.entries.some(item=>JSON.stringify(item.session)===JSON.stringify(active));
    if(active&&readAloudPassageKey(active)!==passageKey){
      if(!await showConfirm(expectedSaved ? "Switch to this saved passage? Your current passage remains on the shelf." : "Switch to this saved passage? Your current unsaved passage will be replaced. Save it to the shelf first to keep it.", {confirmLabel:"Switch passage"}))return;
    }
    if(!alive.current||pending.current)return;
    if(await mutate({kind:"resume",passageKey,expected:active,expectedSaved})==="ok"){
      setShowMeaning(false);setShowShelf(false);setError("");
    }
  }

  async function deleteSaved(entry: SavedReadAloud) {
    const passageKey=readAloudPassageKey(entry.session);
    if (!await showConfirm("Remove this saved passage from the shelf? Your active practice, if any, stays unchanged.", { confirmLabel: "Remove", danger: true })) return;
    if(alive.current)await mutate({kind:"remove",passageKey});
  }

  async function generate() {
    if (current.current || pending.current) return;
    const device=syncFromDevice();
    if(!device.readable||device.active)return;
    const controller = new AbortController();
    pending.current = controller;
    setGenerating(true);
    setError("");
    try {
      const response = await authedFetch("/api/reader/generate", {
        method: "POST",
        body: JSON.stringify({ mode: "read-aloud", level, minutes, topic, expectedUserId: userId }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Couldn't generate passage.");
      const passage = parseReadAloudPassage(result);
      if (!passage) throw new Error("The passage was incomplete. Please try again.");
      if (pending.current !== controller || controller.signal.aborted) return;
      await mutate({kind:"generated",session:{version:1,level,minutes,target,completed:0,understood:false,passage}});
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't generate passage.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setGenerating(false);
      }
    }
  }

  async function newPassage() {
    const snapshot=syncFromDevice(),active=snapshot.active;
    if(!snapshot.readable||!active)return;
    const expectedSaved=!!snapshot.shelf?.entries.some(item=>JSON.stringify(item.session)===JSON.stringify(active));
    if(!await showConfirm(expectedSaved ? "Start a new passage? Your current passage and count remain on the shelf." : "Start a new passage? This replaces your unsaved current passage and repeat progress. Save it to the shelf first to keep it.", {confirmLabel:"New passage",danger:true}))return;
    if(!alive.current||pending.current)return;
    if(await mutate({kind:"new",expected:active,expectedSaved})==="ok"){
      setShowMeaning(false);setError("");
    }
  }
  async function understood() {
    const active=current.current;
    if(active&&await mutate({kind:"understood",passageKey:readAloudPassageKey(active)})==="ok")setShowMeaning(false);
  }
  function repeat() {
    const active=current.current;
    if(active)void mutate({kind:"repeat",passageKey:readAloudPassageKey(active)});
  }
  function changeTarget(value:string) {
    const amount=Number(value),active=current.current;
    if(active)void mutate({kind:"target",passageKey:readAloudPassageKey(active),target:amount});
    else setTarget(amount);
  }
  const finished = !!session && session.completed >= session.target;
  const learning = !!session && (!session.understood || showMeaning);
  const savedActive = !!session && !!shelf?.entries.some(item => JSON.stringify(item.session) === JSON.stringify(session));

  return <div className="fixed inset-0 z-[250] overflow-y-auto bg-slate-50">
    <div className="mx-auto max-w-xl px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <header className="flex items-center justify-between">
        <div><p className="text-xs font-black text-indigo-600">音読練習</p><h2 className="text-2xl font-black text-slate-900">Read Aloud</h2></div>
        <button type="button" onClick={onClose} disabled={generating} aria-label="Close reading drill" className="rounded-xl border bg-white p-3 disabled:opacity-50"><X size={20}/></button>
      </header>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" aria-expanded={showShelf} disabled={generating} onClick={() => {syncFromDevice(); setShowShelf(value => !value); setShelfMessage("");}} className="rounded-xl border bg-white px-3 py-2 text-sm font-bold text-indigo-700 disabled:opacity-50">
          Saved passages ({shelf ? shelf.entries.length + "/" + READ_ALOUD_SHELF_CAP : "unavailable"})
        </button>
        {session && <button type="button" onClick={saveToShelf} disabled={!shelf || savedActive} className="rounded-xl border bg-white px-3 py-2 text-sm font-bold text-indigo-700 disabled:opacity-50">
          {savedActive ? "Saved to shelf" : "Save to shelf"}
        </button>}
      </div>
      {showShelf && <section className="mt-3 space-y-2 rounded-2xl border bg-white p-4" aria-label="Saved Read Aloud passages">
        <p className="text-xs text-slate-500">Saved on this device for your account. Resume without generating again.</p>
        {!shelf ? <p role="alert" className="text-sm text-amber-700">Saved passages cannot be read. Existing storage has not been replaced.</p> :
          shelf.entries.length === 0 ? <p className="text-sm text-slate-500">No saved passages yet. Save a passage you want to practise again.</p> :
          shelf.entries.map(entry => <div key={readAloudPassageKey(entry.session)} className="flex items-center gap-2 rounded-xl border p-3">
            <button type="button" onClick={() => void resumeSaved(entry)} className="min-w-0 flex-1 text-left">
              <p className="truncate text-sm font-bold text-slate-800">{entry.label}</p>
              <p className="text-xs text-slate-500">{entry.session.level} · ~{entry.session.minutes} min · {entry.session.completed}/{entry.session.target} reads</p>
              <p className="text-xs text-slate-500">Last practiced {new Date(entry.lastPracticed).toLocaleDateString()}</p>
            </button>
            <button type="button" onClick={() => void deleteSaved(entry)} aria-label={"Remove saved passage " + entry.label} className="rounded-lg border px-2 py-1 text-xs text-rose-700">Remove</button>
          </div>)}
      </section>}
      {shelfMessage && <p role="status" className="mt-2 text-xs text-slate-600">{shelfMessage}</p>}
      {!session ? <section className="mt-7 space-y-4 rounded-2xl border bg-white p-5">
        <p className="text-sm text-slate-600">Understand one everyday Japanese passage, then read the whole passage aloud several times. No microphone needed.</p>
        <fieldset disabled={generating} className="space-y-4 disabled:opacity-70">
          <CustomSelect label="Difficulty" value={level} onChange={setLevel} options={READ_LEVELS.map(value => ({value, label: value}))}/>
          <CustomSelect label="Approximate passage length" value={String(minutes)} onChange={value => setMinutes(Number(value))} options={durations}/>
          <CustomSelect label="Repeat goal" value={String(target)} onChange={changeTarget} options={repeatOptions}/>
          <label className="block text-xs font-bold text-slate-700">Topic (optional)
            <input value={topic} onChange={e => setTopic(e.target.value)} maxLength={100} placeholder="e.g. lunch with a friend" className="mt-2 w-full rounded-xl border border-slate-200 p-3 text-sm"/>
          </label>
          <button type="button" onClick={generate} className={primary} disabled={generating}>{generating ? "Generating passage…" : "Generate passage"}</button>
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
          <CustomSelect label="Repeat goal" value={String(session.target)} onChange={changeTarget} options={repeatOptions.filter(option => Number(option.value) >= session.completed)}/>
        </div>
        <article className="rounded-2xl border bg-white p-5">
          <p className="mb-3 text-xs font-black uppercase tracking-widest text-slate-500">Your passage</p>
          <p lang="ja" className="whitespace-pre-wrap break-words text-lg font-semibold leading-loose text-slate-900">{session.passage.text}</p>
        </article>
        {learning && <section className="rounded-2xl border bg-white p-5 space-y-5">
          <div><h3 className="font-black text-slate-900">Full meaning</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{session.passage.meaning}</p></div>
          <div><h3 className="font-black text-slate-900">Useful vocabulary</h3><ul className="mt-2 space-y-2 text-sm text-slate-700">{session.passage.vocabulary.map((v, i) => <li key={i}><strong lang="ja">{v.word}</strong> <span lang="ja" className="text-indigo-700">({v.reading})</span> · {v.meaning}</li>)}</ul></div>
          <div><h3 className="font-black text-slate-900">Check your understanding</h3><p className="mt-1 text-xs text-slate-500">Answer in your head, then reveal the answer.</p>{session.passage.questions.map((q, i) => <details key={i} className="mt-2 rounded-xl border p-3 text-sm"><summary className="cursor-pointer font-semibold text-slate-800">{q.question}</summary><p className="mt-2 leading-relaxed text-slate-700">{q.answer}</p></details>)}</div>
          {!session.understood && <button type="button" onClick={understood} className={primary}>I understand — start reading aloud</button>}
        </section>}
        {session.understood && <section className="space-y-3 rounded-2xl border bg-white p-5">
          {finished ? <div role="status" className="text-center"><Check className="mx-auto text-emerald-600"/><h3 className="font-black text-slate-900">Repeat goal complete!</h3><p className="text-sm text-slate-600">Great work. You can increase your goal or start a new passage.</p></div> : <>
            <p className="text-sm text-slate-600">Read the entire passage aloud, then tap once when finished. Repeat the same passage.</p>
            <button type="button" onClick={repeat} className={primary}>Finished reading once</button>
          </>}
          <button type="button" onClick={() => setShowMeaning(v => !v)} className="w-full rounded-xl border p-3 text-sm font-bold text-indigo-700"><BookOpen size={16} className="inline mr-2"/>{showMeaning ? "Hide study notes" : "Review meaning and vocabulary"}</button>
        </section>}
        <button type="button" onClick={newPassage} className="w-full rounded-xl border bg-white p-3 text-sm font-bold text-slate-700"><RotateCcw size={16} className="inline mr-2"/>New passage</button>
        <p className="text-xs text-slate-500">Your active passage and manual count stay on this device when you leave. Save to shelf to revisit it after starting another.</p>
      </div>}
      {storageWarning && <p role="alert" className="mt-4 text-sm text-amber-700">Device storage is unavailable. Your progress may not be saved when you close.</p>}
      {error && <p role="alert" className="mt-4 text-sm text-rose-700">{error}</p>}
    </div>
  </div>;
}
