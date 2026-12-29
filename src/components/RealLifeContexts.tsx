"use client";
import {recordRoutineCompletion} from "@/lib/routineCountClient";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Lightbulb, MessageCircle, Sparkles } from "lucide-react";
import { authedFetch } from "@/lib/authedFetch";
import { CONTEXT_LEVELS, batchSize, contextLevel, parseContexts, type ContextLevel, type RealLifeContext } from "@/lib/realLifeContexts";

export default function RealLifeContexts({ userId, cardId, defaultLevel }: {
  userId: string; cardId: string; defaultLevel?: string | null;
}) {
  const [level, setLevel] = useState<ContextLevel>(contextLevel(defaultLevel) ? defaultLevel : "N4");
  // Remount the request lane when level changes; never display another level's data.
  return <div className="mb-4 border border-indigo-100 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950 rounded-2xl p-3 space-y-3">
    <div className="flex items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-black text-indigo-700 dark:text-indigo-200"><MessageCircle size={16} /> Use in real life</h3>
      <label className="flex gap-1 items-center text-xs text-indigo-600 dark:text-indigo-300">
        Level
        <select aria-label="Speaking challenge level" className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-100 border border-indigo-100 dark:border-slate-600" value={level} onChange={e => {
          if (contextLevel(e.target.value)) setLevel(e.target.value);
        }}>
          {CONTEXT_LEVELS.map(l => <option key={l}>{l}</option>)}
        </select>
      </label>
    </div>
    <ContextLane key={`${userId}:${cardId}:${level}`} userId={userId} cardId={cardId} level={level} />
  </div>;
}

function ContextLane({ userId, cardId, level }: { userId: string; cardId: string; level: ContextLevel }) {
  const [contexts, setContexts] = useState<RealLifeContext[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [index, setIndex] = useState(0);
  const [hint, setHint] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [completed,setCompleted]=useState<Set<number>>(new Set());
  const active = useRef<AbortController | null>(null);
  const request = useCallback(async (action: "load" | "generate", expectedCount?: number) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("Request timed out. Reload saved contexts."));
      }, action === "load" ? 15000 : 65000);
    });
    try {
      const response = await Promise.race([authedFetch("/api/real-life-contexts", {
        method: "POST", signal: controller.signal,
        body: JSON.stringify({ action, cardId, level, expectedUserId: userId, expectedCount }),
      }), deadline]);
      const data = await Promise.race([response.json(), deadline]);
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Could not load practice.");
      const parsed = parseContexts(data?.contexts);
      if (!parsed) throw new Error("Invalid practice response.");
      if (controller.signal.aborted || active.current !== controller) return;
      setContexts(parsed);
      setNotice(typeof data?.notice === "string" ? data.notice : "");
      setLoaded(true);
      setIndex(action === "generate" && expectedCount !== undefined && parsed.length > expectedCount ? expectedCount : 0);
      setHint(false);
      setRevealed(false);
    } catch (err) {
      if ((!controller.signal.aborted || timedOut) && active.current === controller) {
        setError(err instanceof Error ? err.message : "Could not load practice.");
        // A stale count is safe server-side. Offer a cache reload rather than an automatic retry/spend.
      }
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }, [cardId, level, userId]);
  useEffect(() => {
    void request("load");
    return () => { active.current?.abort(); active.current = null; };
  }, [request]);

  const context = contexts[index];
  const count = batchSize(contexts.length);
  return <div className="space-y-3 text-sm text-slate-700 dark:text-slate-100">
    {busy && <p role="status" className="text-xs text-indigo-600 dark:text-indigo-300">{loaded ? "Preparing new practice…" : "Loading saved practice…"}</p>}
    {notice && <p role="status" className="text-xs text-indigo-600 dark:text-indigo-300">{notice}</p>}
    {error && <div role="alert" className="space-y-2">
      <p className="text-xs text-rose-600 dark:text-rose-300">{error}</p>
      <button type="button" onClick={() => void request("load")} disabled={busy} className="text-xs font-bold text-indigo-700 dark:text-indigo-300 underline">Reload saved contexts</button>
    </div>}
    {context ? <>
      <p className="text-xs font-bold text-indigo-600 dark:text-indigo-300">Context {index + 1} of {contexts.length}</p>
      <div className="rounded-xl p-3 bg-white dark:bg-slate-800 border border-indigo-100 dark:border-slate-700 space-y-2">
        <p className="text-[10px] font-black tracking-wide uppercase text-slate-500 dark:text-slate-300">Situation</p>
        <p>{context.situation}</p>
        <p className="text-[10px] font-black tracking-wide uppercase text-slate-500 dark:text-slate-300">Your challenge</p>
        <p className="font-bold">{context.challenge}</p>
        <p className="text-xs text-slate-500 dark:text-slate-300">Say your response aloud in Japanese first. No microphone or recording needed.</p>
        {!revealed && <>
          <button type="button" onClick={() => setHint(v => !v)} className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600 dark:text-indigo-300"><Lightbulb size={14} /> {hint ? "Hide hint" : "Show hint"}</button>
          {hint && <p className="text-xs leading-relaxed">{context.hint}</p>}
          <button type="button" onClick={() => setRevealed(true)} className="w-full bg-indigo-600 text-white rounded-xl py-3 text-xs font-bold">I tried aloud · Reveal answer</button>
        </>}
        {revealed && <div className="border-t border-indigo-100 dark:border-slate-700 pt-2 space-y-1" aria-live="polite">
          <p className="text-[10px] uppercase font-black text-indigo-600 dark:text-indigo-300">Natural answer</p>
          <p lang="ja" className="text-base font-bold">{context.answer}</p>
          <p className="text-xs">{context.meaning}</p>
          <p className="text-xs text-slate-500 dark:text-slate-300 leading-relaxed">{context.explanation}</p>
          <button type="button" disabled={completed.has(index)||busy} onClick={async()=>{
            // The cache is append-only for card + level; its existing slot is
            // stable across devices and reloads. Reveal alone earns nothing.
            if(await recordRoutineCompletion(userId,"real_life",cardId+":"+level+":"+index))setCompleted(prev=>new Set(prev).add(index));
          }} className="w-full mt-2 rounded-xl bg-indigo-600 py-3 text-xs font-bold text-white disabled:opacity-50">{completed.has(index)?"Attempt saved":"Finish speaking attempt"}</button>
        </div>}
      </div>
      <button type="button" disabled={busy} onClick={() => {
        setIndex(v => (v + 1) % contexts.length); setHint(false); setRevealed(false);
      }} className="w-full flex items-center justify-center gap-1 py-2.5 rounded-xl border border-indigo-200 dark:border-indigo-700 font-bold text-indigo-700 dark:text-indigo-200 disabled:opacity-50">Next saved context <ChevronRight size={15} /></button>
    </> : loaded && !busy && <p>Practice this word in everyday situations. Try speaking before revealing the Japanese answer.</p>}
    {loaded && count > 0 && <button type="button" disabled={busy} onClick={() => void request("generate", contexts.length)}
      className="w-full rounded-xl border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-800 flex items-center justify-center gap-1.5 py-3 font-bold text-xs text-indigo-700 dark:text-indigo-200 disabled:opacity-50">
      <Sparkles size={14} /> {contexts.length ? `Generate ${count} more` : "Generate 3 contexts"} ({contexts.length}/10 saved)
    </button>}
    {loaded && count === 0 && <p className="text-xs text-slate-500 dark:text-slate-300">10 saved contexts. Keep practicing with Next.</p>}
  </div>;
}
