"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, RotateCcw, X } from "lucide-react";
import CustomSelect from "@/components/CustomSelect";
import { authedFetch } from "@/lib/authedFetch";
import { useAppAlert } from "@/context/AlertContext";
import { READ_LEVELS, completeReadAloud, parseReadAloudPassage, parseReadAloudSession,
  readAloudKey, setReadAloudTarget, type ReadAloudSession } from "@/lib/readAloudSession";

const durations = Array.from({ length: 5 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} min` }));
const repeatOptions = Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} time${i ? "s" : ""}` }));
const primary = "w-full rounded-xl bg-indigo-600 px-4 py-4 text-sm font-bold text-white disabled:opacity-50";

export default function ReadingAloudDrill({ userId, onClose }: { userId: string; onClose: () => void }) {
  const key = readAloudKey(userId);
  const [session, setSession] = useState<ReadAloudSession | null>(() => {
    try { return parseReadAloudSession(window.localStorage.getItem(key)); } catch { return null; }
  });
  const current = useRef(session);
  const pending = useRef<AbortController | null>(null);
  const [level, setLevel] = useState(session?.level ?? "N4");
  const [minutes, setMinutes] = useState(session?.minutes ?? 2);
  const [target, setTarget] = useState(session?.target ?? 5);
  const [topic, setTopic] = useState("");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [storageWarning, setStorageWarning] = useState(false);
  const [showMeaning, setShowMeaning] = useState(false);
  const { showConfirm } = useAppAlert();

  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);

  function persist(next: ReadAloudSession | null) {
    current.current = next;
    setSession(next);
    try {
      if (next) window.localStorage.setItem(key, JSON.stringify(next));
      else window.localStorage.removeItem(key);
      setStorageWarning(false);
    } catch { setStorageWarning(true); }
  }

  async function generate() {
    if (current.current || pending.current) return;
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
      persist({ version: 1, level, minutes, target, completed: 0, understood: false, passage });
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
    if (!current.current || !await showConfirm("Start a new passage? This replaces your saved passage and repeat progress.", { confirmLabel: "New passage", danger: true })) return;
    persist(null);
    setShowMeaning(false);
    setError("");
  }
  function understood() {
    if (current.current) persist({ ...current.current, understood: true });
    setShowMeaning(false);
  }
  function repeat() {
    if (current.current) persist(completeReadAloud(current.current));
  }
  function changeTarget(value: string) {
    const amount = Number(value);
    setTarget(amount);
    if (current.current) persist(setReadAloudTarget(current.current, amount));
  }
  const finished = !!session && session.completed >= session.target;
  const learning = !!session && (!session.understood || showMeaning);

  return <div className="fixed inset-0 z-[250] overflow-y-auto bg-slate-50">
    <div className="mx-auto max-w-xl px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <header className="flex items-center justify-between">
        <div><p className="text-xs font-black text-indigo-600">音読練習</p><h2 className="text-2xl font-black text-slate-900">Read Aloud</h2></div>
        <button type="button" onClick={onClose} disabled={generating} aria-label="Close reading drill" className="rounded-xl border bg-white p-3 disabled:opacity-50"><X size={20}/></button>
      </header>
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
        <p className="text-xs text-slate-500">Passage and progress are saved on this device for your account.</p>
      </div>}
      {storageWarning && <p role="alert" className="mt-4 text-sm text-amber-700">Device storage is unavailable. Your progress may not be saved when you close.</p>}
      {error && <p role="alert" className="mt-4 text-sm text-rose-700">{error}</p>}
    </div>
  </div>;
}
