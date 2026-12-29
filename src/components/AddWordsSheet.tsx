"use client";
import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Plus, Loader2, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import {signalPendingWordsMutation} from "@/lib/activityReads";
import { translations } from "@/lib/languages";
import { useAddWords } from "@/hooks/useAddWords";
import CustomSelect from "@/components/CustomSelect";
import type { ImportMode } from "@/lib/cardMetadata";
import AddedWordsSummary from "@/components/AddedWordsSummary";

const t = translations.en;

/**
 * The same add-word bottom sheet (Word / Paste / Queue tabs, AI generation,
 * added-words summary) used by the stats page's Add Sheet — extracted so the
 * Study tab can open the identical flow from its own "+" button without
 * duplicating it. Each caller owns its own trigger button and open state;
 * this component owns everything from the sheet down.
 */
export default function AddWordsSheet({
  userId,
  deckId,
  isAdmin,
  blocklist,
  open,
  onClose,
  onAdded,
  onQueueCountChange,
  initialTab = "word",
}: {
  userId: string;
  deckId: string;
  isAdmin?: boolean;
  blocklist?: string[];
  open: boolean;
  onClose: () => void;
  onAdded?: () => void;
  onQueueCountChange?: (count: number) => void;
  initialTab?: "word" | "paste" | "queue";
}) {
  const {
    loading,
    addedWordsSummary,
    showSummary,
    setShowSummary,
    processWords,
    deleteFromSummary,
    relatedWords,
    relatedWordsLoading,
    relatedWordsAttempted,
    addRelatedWord,
    limitApplied,
  } = useAddWords({ userId, deckId, isAdmin, blocklist, onAdded });

  const [input, setInput] = useState("");
  const [batchInput, setBatchInput] = useState("");
  const [importType, setImportType] = useState<ImportMode>("auto");
  const [importBusy, setImportBusy] = useState(false);
  const [addSheetTab, setAddSheetTab] = useState<"word" | "paste" | "queue">(initialTab);
  const [pendingWords, setPendingWords] = useState<string[]>([]);
  const [wordListText, setWordListText] = useState("");
  const [visibleViewport, setVisibleViewport] = useState<{ top: number; height: number } | null>(null);

  // Android Chrome / PWA keyboards often overlay fixed bottom sheets instead of
  // resizing the layout viewport. Follow the visual viewport so the footer stays
  // immediately ABOVE the keyboard rather than underneath it.
  useEffect(() => {
    if (!open) { setVisibleViewport(null); return; }
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setVisibleViewport({
      top: viewport.offsetTop,
      height: viewport.height,
    });
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [open]);

  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Pre-populate from localStorage immediately, then reconcile with Supabase — same
  // merge-on-load as the stats page, so the queue is consistent between both entry points.
  useEffect(() => {
    if (!userId) return;
    let localWords: string[] = [];
    try {
      const stored = localStorage.getItem(`flashkado-word-list-${userId}`);
      localWords = stored ? JSON.parse(stored) : [];
      if (localWords.length > 0) setPendingWords(localWords);
    } catch {
      /* ignore */
    }

    supabase
      .from("profiles")
      .select("pending_words")
      .eq("id", userId)
      .single()
      .then(({ data }) => {
        const dbWords: string[] = data?.pending_words ?? [];
        const merged = [...new Set([...dbWords, ...localWords])];
        setPendingWords(merged);
        localStorage.setItem(`flashkado-word-list-${userId}`, JSON.stringify(merged));
      });
  }, [userId]);

  useEffect(() => {
    onQueueCountChange?.(pendingWords.length);
  }, [pendingWords.length, onQueueCountChange]);

  useEffect(() => {
    if (open) setAddSheetTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (open && addSheetTab === "queue") setWordListText(pendingWords.join("\n"));
  }, [open, addSheetTab, pendingWords]);

  const syncWordList = (newList: string[]) => {
    setPendingWords(newList);
    localStorage.setItem(`flashkado-word-list-${userId}`, JSON.stringify(newList));
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      supabase.from("profiles").update({ pending_words: newList }).eq("id", userId)
        .then(({ error: e }) => { if (e) console.error("[DB word-list sync]", e.code, e.message); else signalPendingWordsMutation(userId); });
    }, 1000);
  };

  // Cancel any pending debounce and write immediately — used when closing the sheet or
  // adding to the deck, so a quick close/click right after typing can't lose the edit.
  const flushWordList = (newList: string[]) => {
    setPendingWords(newList);
    localStorage.setItem(`flashkado-word-list-${userId}`, JSON.stringify(newList));
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    supabase.from("profiles").update({ pending_words: newList }).eq("id", userId)
      .then(({ error: e }) => { if (e) console.error("[DB word-list flush]", e.code, e.message); else signalPendingWordsMutation(userId); });
  };

  const closeAndFlush = () => {
    flushWordList(wordListText.split("\n").map((w) => w.trim()).filter(Boolean));
    onClose();
  };

  const importCards = async (inputLines: string[], source: "word" | "paste" | "queue") => {
    if (loading || importBusy) return;
    const lines = [...new Set(inputLines.map(line => line.trim()).filter(Boolean))];
    if (!lines.length) return;
    setImportBusy(true);
    try {
      // No preview: use the existing add flow and show its completion summary.
      const added = await processWords(lines, { cardType: importType });
      if (added.size === 0) return;
      if (source === "word") setInput("");
      if (source === "paste") setBatchInput("");
      if (source === "queue") {
        const remaining = wordListText.split("\n").map(line => line.trim()).filter(line => line && !added.has(line));
        flushWordList(remaining);
        setWordListText(remaining.join("\n"));
      }
      if (source !== "word") onClose();
    } finally { setImportBusy(false); }
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-x-0 top-0 z-[250] flex flex-col justify-end"
          style={{
            height: visibleViewport?.height ?? "100dvh",
            transform: `translateY(${visibleViewport?.top ?? 0}px)`,
          }}
        >
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.28, ease: "easeOut" }}
            className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm"
            onClick={closeAndFlush}
          />
          <motion.div
            initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
            transition={{ duration: 0.38, ease: [0.32, 0.72, 0, 1] }}
            className="relative bg-white rounded-t-[2rem] shadow-2xl flex flex-col max-h-[90%] min-h-0"
          >
            <div className="flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 bg-slate-200 rounded-full" />
            </div>

            <div className="flex items-center gap-1 px-5 pt-2 pb-3 border-b border-slate-100">
              {(["word", "paste", "queue"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setAddSheetTab(tab)}
                  className={`relative flex-1 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${addSheetTab === tab ? "bg-indigo-600 text-white shadow-sm" : "text-slate-400 hover:text-slate-600"}`}
                >
                  {tab === "word" && "Word"}
                  {tab === "paste" && "Paste"}
                  {tab === "queue" && "Queue"}
                  {tab === "queue" && pendingWords.length > 0 && (
                    <span className={`absolute -top-1.5 -right-1 text-[9px] font-black rounded-full w-4 h-4 flex items-center justify-center ${addSheetTab === "queue" ? "bg-white text-indigo-600" : "bg-indigo-600 text-white"}`}>
                      {pendingWords.length}
                    </span>
                  )}
                </button>
              ))}
              <button
                onClick={closeAndFlush}
                className="ml-2 w-8 h-8 flex items-center justify-center rounded-full bg-slate-100 text-slate-400 hover:bg-slate-200 shrink-0"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-5">
              <div className="mb-3 flex justify-end">
                <CustomSelect compact label="Import type" value={importType}
                  onChange={value => setImportType(value as ImportMode)}
                  options={[
                    {value:"auto",label:"Auto Detect (AI)"},
                    {value:"vocabulary",label:"Vocabulary"},
                    {value:"phrase",label:"Phrases"},
                  ]} />
              </div>
              {addSheetTab === "word" && (
                <div className="flex flex-col gap-4">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">{importType === "vocabulary" ? "Japanese or English word" : "Japanese word or expression"}</p>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          value={input}
                          onChange={(e) => setInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && input.trim()) {
                              void importCards(input.split("\n").filter((l) => l.trim()), "word");
                            }
                          }}
                          placeholder={importType === "phrase" ? "そういうことか！" : "食べる / そうなんだ…"}
                          className="w-full bg-slate-50 border border-slate-200 rounded-2xl pl-4 pr-10 py-3.5 text-base font-bold outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all"
                        />
                        {input && (
                          <button
                            type="button"
                            onClick={() => setInput("")}
                            className="absolute right-3 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-full text-slate-300 hover:bg-slate-200 hover:text-slate-500 active:scale-90 transition-all"
                            title="Clear"
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  <p className="text-center text-[10px] text-slate-400 font-bold">AI generates readings, natural meanings and usage notes. A summary appears after adding.</p>
                </div>
              )}

              {addSheetTab === "paste" && (() => {
                const lines = batchInput.split("\n").map((l) => l.trim()).filter(Boolean);
                const looksLikeText = importType === "vocabulary" && lines.some((l) => l.length > 30);
                let hint: { label: string; emoji: string } | null = null;
                if (lines.length > 0) {
                  hint = looksLikeText
                    ? { emoji: "📖", label: "Looks like longer text — use the Reader" }
                    : { emoji: "📋", label: `${lines.length} entries` };
                }
                return (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{importType === "vocabulary" ? "One word per line" : "One word or phrase per line"}</p>
                      {hint && (
                        <span className="text-[10px] font-black bg-indigo-50 text-indigo-600 border border-indigo-100 px-2 py-0.5 rounded-full">
                          {hint.emoji} {hint.label}
                        </span>
                      )}
                    </div>
                    <textarea
                      value={batchInput}
                      onChange={(e) => setBatchInput(e.target.value)}
                      rows={9}
                      className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all resize-none font-mono leading-relaxed"
                      placeholder={importType === "vocabulary" ? "食べる\n勉強\n彼女" : "そういうことか！\n今向かってる\nちょっと遅れる"}
                    />
                    <p className="text-center text-[10px] text-slate-400 font-bold">
                      Have lyrics or a story? Paste it in Practice → Reader to pick out the words you don&apos;t have yet. Expressions entered as phrases stay intact.
                    </p>
                  </div>
                );
              })()}

              {addSheetTab === "queue" && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{pendingWords.length} word{pendingWords.length !== 1 ? "s" : ""} queued · one per line</p>
                    <button onClick={() => { flushWordList([]); setWordListText(""); }} className="text-[10px] font-black text-rose-400 hover:text-rose-500 uppercase tracking-widest">Clear all</button>
                  </div>
                  <textarea
                    value={wordListText}
                    onChange={(e) => setWordListText(e.target.value)}
                    onBlur={(e) => syncWordList(e.target.value.split("\n").map((w) => w.trim()).filter(Boolean))}
                    rows={10}
                    className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all resize-none font-mono leading-relaxed"
                    placeholder={"食べる\n勉強\n彼女\n…"}
                  />
                </div>
              )}
            </div>
            {/* This footer is outside the scrolling fields. The sheet itself
                follows visualViewport, so Add remains tappable with the IME up. */}
            <div className="shrink-0 border-t border-slate-100 bg-white px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => {
                  if (addSheetTab === "word") {
                    void importCards(input.split("\n").filter(w => w.trim()), "word");
                  } else if (addSheetTab === "paste") {
                    void importCards(batchInput.split("\n").map(w => w.trim()).filter(Boolean), "paste");
                  } else {
                    void importCards(wordListText.split("\n").map(w => w.trim()).filter(Boolean), "queue");
                  }
                }}
                disabled={loading || importBusy || !(addSheetTab === "word" ? input.trim() : addSheetTab === "paste" ? batchInput.trim() : wordListText.trim())}
                className="w-full min-h-12 py-3 bg-indigo-600 text-white rounded-2xl font-black text-sm uppercase tracking-widest active:scale-[0.98] disabled:opacity-40 flex items-center justify-center gap-2 shadow-sm"
              >
                {loading || importBusy
                  ? <><Loader2 size={16} className="animate-spin" /> Adding…</>
                  : <><Plus size={16} /> {addSheetTab === "queue" ? "Add Queue to Deck" : addSheetTab === "paste" ? "Add to Deck" : "Add to Deck"}</>}
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {showSummary && (
        <AddedWordsSummary
          words={addedWordsSummary}
          onClose={() => setShowSummary(false)}
          onDelete={(word) => deleteFromSummary(word.id)}
          relatedWords={relatedWords}
          relatedWordsLoading={relatedWordsLoading}
          relatedWordsAttempted={relatedWordsAttempted}
          onAddRelated={addRelatedWord}
          limitApplied={limitApplied}
        />
      )}

      {loading && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[260] flex flex-col items-center justify-center text-white">
          <div className="w-16 h-16 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mb-4"></div>
          <p className="text-lg font-bold animate-pulse">{t.ai_building}</p>
        </div>
      )}
    </>
  );
}
