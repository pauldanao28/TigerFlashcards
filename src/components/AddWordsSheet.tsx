"use client";
import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Plus, Loader2, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import {pendingWordsOverlay,beginPendingWordsWrite,writePendingWords,capturePendingWordsRead,acceptsPendingWordsRead} from "@/lib/activityReads";
import {samePendingWords,type PendingWordsTicket} from "@/lib/pendingWordsBadge";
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
  const [pendingReadyOwner,setPendingReadyOwner]=useState<string|null>(null);
  const [queueSyncFailed,setQueueSyncFailed]=useState(false);
  const [queueLoadFailed,setQueueLoadFailed]=useState(false);
  const wordsRef=useRef<{userId:string;words:string[]}>({userId,words:[]});
  const accountRef=useRef(userId);accountRef.current=userId;
  const mountedRef=useRef(true);
  useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;};},[]);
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

  const syncTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
  const scheduledRef=useRef<PendingWordsTicket|null>(null);
  function installLocal(id:string,words:readonly string[],persist=true){
    if(accountRef.current!==id)return;
    const next=[...words];wordsRef.current={userId:id,words:next};
    setPendingWords(previous=>samePendingWords(previous,next)?previous:next);
    if(persist)try{localStorage.setItem(`flashkado-word-list-${id}`,JSON.stringify(next));}catch{}
  }
  function send(ticket:PendingWordsTicket){
    void writePendingWords(ticket).then(success=>{
      if(!mountedRef.current||accountRef.current!==ticket.userId)return;
      const current=pendingWordsOverlay(ticket.userId);
      if(current?.ticket===ticket)setQueueSyncFailed(!success&&current.status==="failed");
      else if(!current)setQueueSyncFailed(false);
    });
  }
  function clearScheduled(){
    if(syncTimerRef.current!==null)clearTimeout(syncTimerRef.current);
    syncTimerRef.current=null;
    const ticket=scheduledRef.current;scheduledRef.current=null;return ticket;
  }
  // Always-mounted closed sheets do not repeatedly fetch or report an empty
  // queue. Opening uses the exact local pending snapshot first; the original
  // merge-on-load behavior remains for an account without an unconfirmed edit.
  useEffect(()=>{
    if(!userId||!open)return;
    const id=userId;let cancelled=false;
    setPendingReadyOwner(null);setQueueSyncFailed(false);setQueueLoadFailed(false);
    const overlay=pendingWordsOverlay(id);
    if(overlay){
      installLocal(id,overlay.ticket.words);setPendingReadyOwner(id);setQueueSyncFailed(overlay.status==="failed");
    }else{
      let localWords:string[]=[],hasLocal=false,verified=false;
      try{const raw=localStorage.getItem(`flashkado-word-list-${id}`),parsed=JSON.parse(raw??"null");if(Array.isArray(parsed)&&parsed.every(word=>typeof word==="string")){localWords=parsed;hasLocal=true;}}catch{}
      installLocal(id,localWords,false);
      const read=capturePendingWordsRead(id);
      void(async()=>{
        try{
          const {data,error}=await supabase.from("profiles").select("pending_words").eq("id",id).abortSignal(AbortSignal.timeout(10000)).single();
          if(cancelled||accountRef.current!==id||!read||!acceptsPendingWordsRead(read))return;
          if(!error&&data){verified=true;installLocal(id,[...new Set([...(data.pending_words??[]),...localWords])]);}
        }catch{}finally{
          if(!cancelled&&accountRef.current===id){
            const pending=pendingWordsOverlay(id);
            if(pending){installLocal(id,pending.ticket.words);setQueueSyncFailed(pending.status==="failed");}
            if(pending||verified||hasLocal)setPendingReadyOwner(id);else setQueueLoadFailed(true);
          }
        }
      })();
    }
    return()=>{
      cancelled=true;
      const ticket=clearScheduled();
      // Preserve the old account's local edit on close/unmount. The writer
      // verifies session identity before dispatch, and never clears a newer edit.
      if(ticket?.userId===id)send(ticket);
    };
  },[userId,open]);

  useEffect(()=>{
    if(open&&pendingReadyOwner===userId)onQueueCountChange?.(pendingWords.length);
  },[open,pendingReadyOwner,userId,pendingWords.length,onQueueCountChange]);
  useEffect(()=>{if(open)setAddSheetTab(initialTab);},[open,initialTab]);
  useEffect(()=>{if(open&&addSheetTab==="queue")setWordListText(pendingWords.join("\n"));},[open,addSheetTab,pendingWords]);

  function stageWords(newList:string[]):PendingWordsTicket|null{
    if(accountRef.current!==userId||pendingReadyOwner!==userId)return null;
    const overlay=pendingWordsOverlay(userId);
    const current=wordsRef.current.userId===userId?wordsRef.current.words:[];
    if(samePendingWords(current,newList)&&!overlay)return null; // observation/no edit
    installLocal(userId,newList);
    setQueueSyncFailed(false);
    return beginPendingWordsWrite(userId,newList);
  }
  const syncWordList=(newList:string[])=>{
    const ticket=stageWords(newList);if(!ticket)return;
    clearScheduled();scheduledRef.current=ticket;
    syncTimerRef.current=setTimeout(()=>{if(scheduledRef.current!==ticket)return;clearScheduled();send(ticket);},1000);
  };
  const flushWordList=(newList:string[])=>{
    const ticket=stageWords(newList);const scheduled=clearScheduled();
    if(ticket)send(ticket);else if(scheduled?.userId===userId)send(scheduled);
  };
  const closeAndFlush=()=>{
    // The Word/Paste tabs have no queue textarea. Do not overwrite an existing
    // queue with the empty initial string merely because the sheet was closed.
    if(addSheetTab==="queue"&&pendingReadyOwner===userId)flushWordList(wordListText.split("\n").map(w=>w.trim()).filter(Boolean));
    else {const ticket=clearScheduled();if(ticket?.userId===userId)send(ticket);}
    onClose();
  };

  const importCards = async (inputLines: string[], source: "word" | "paste" | "queue") => {
    if (loading || importBusy || source==="queue"&&pendingReadyOwner!==userId) return;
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
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{pendingReadyOwner!==userId?(queueLoadFailed?"Queue unavailable · reopen to retry":"Loading queue…"):`${pendingWords.length} word${pendingWords.length!==1?"s":""} queued · one per line`}</p>
                    <button disabled={pendingReadyOwner!==userId} onClick={() => { flushWordList([]); setWordListText(""); }} className="text-[10px] font-black text-rose-400 hover:text-rose-500 uppercase tracking-widest">Clear all</button>
                  </div>
                  {queueSyncFailed&&<div role="status" className="flex items-center justify-between gap-2 rounded-xl bg-amber-50 p-2 text-xs text-amber-800"><span>Queue saved locally. Account sync failed.</span><button type="button" className="font-bold" onClick={()=>flushWordList(wordsRef.current.words)}>Retry sync</button></div>}
                  <textarea
                    value={wordListText}
                    onChange={(e) => setWordListText(e.target.value)}
                    disabled={pendingReadyOwner!==userId} onBlur={(e) => syncWordList(e.target.value.split("\n").map((w) => w.trim()).filter(Boolean))}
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
                disabled={loading || importBusy || addSheetTab==="queue"&&pendingReadyOwner!==userId || !(addSheetTab === "word" ? input.trim() : addSheetTab === "paste" ? batchInput.trim() : wordListText.trim())}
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
