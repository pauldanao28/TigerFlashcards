"use client";
import { useRoutinePractice } from "@/context/RoutineTimeContext";
import { useState, useEffect, useRef, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import { readWeakRescueProgress, readWeakRescueRecurring, saveWeakRescueRound, flushWeakRescueRounds, countPendingRescueRounds, invalidateRescueRoundHistory, WEAK_RESCUE_UPDATED, type RescueProgressView, type RecurringMistake } from "@/lib/weakRescueClient";
import { finalizeRescueRound, normalizeRescueChoice } from "@/lib/weakRescueProgress";
import { studyGoalDay } from "@/lib/dailyStudyGoal";
import { supabase } from "@/lib/supabase";
import {signalWeakWordsMutation} from "@/lib/activityReads";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronLeft, X, Loader2, Lightbulb, List } from "lucide-react";
import { authedFetch } from "@/lib/authedFetch";
import { getTodayUsage, AiUsageInfo } from "@/lib/aiUsage";
import { useAppAlert } from "@/context/AlertContext";
import { queuePendingWords } from "@/lib/pendingWords";
import TappableText, { kanjiRe, type WordTapHandler } from "@/components/TappableText";
import WordLookupSheet from "@/components/WordLookupSheet";
import { useWordLookup } from "@/hooks/useWordLookup";
import type { KanjiMnemonic } from "@/lib/types";

const POOL_SIZE = 10;
// Cards’ raw daily struggle threshold stays unchanged; rescue availability
// additionally excludes the words from actual completed rounds.
const DAILY_STRUGGLE_THRESHOLD = 3;

const singaporeDay = studyGoalDay;
type ActiveRescueRound={account:string;id:string;startedAt:number;day:string;answered:{cardId:string;wrongChoice?:string}[];sealed?:boolean};

interface ScoreDir { pass: number; fail: number; total: number; percent: number }
interface DeckRow {
  id: string;
  japanese: string;
  reading: string;
  english: string;
  mnemonic?: KanjiMnemonic | null;
  scores: { jp_to_en: ScoreDir; en_to_jp: ScoreDir };
  reflex_attempts: number;
  todayFails: number;
}
interface KnownConnection { japanese: string; reading: string; english: string; shared: string }
interface QuizCard extends DeckRow {
  sentence_jp: string;
  sentence_en: string;
  choices: string[];
  answer: string;
  explanation: string;
}

// Same highlight-the-target-word rendering as the Reading Quiz — tappable, furigana
// withheld until answered so it doesn't give the word away before the choice is made.
function HighlightedWord({ word, reading, onWordTap }: { word: string; reading: string; onWordTap: WordTapHandler }) {
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  return (
    <mark
      className="bg-amber-200 text-amber-900 rounded-sm px-0.5 not-italic font-black cursor-pointer active:opacity-70 transition-opacity"
      onClick={(e) => { e.stopPropagation(); onWordTap(word, reading, e); }}
      onTouchStart={(e) => { touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current;
        touchStartRef.current = null;
        if (!start) return;
        const dx = Math.abs(e.changedTouches[0].clientX - start.x);
        const dy = Math.abs(e.changedTouches[0].clientY - start.y);
        if (dx < 8 && dy < 8) { e.preventDefault(); e.stopPropagation(); onWordTap(word, reading, e as unknown as React.MouseEvent); }
      }}
    >
      {word}
    </mark>
  );
}

function HighlightedSentence({ sentence, word, reading, onWordTap }: { sentence: string; word: string; reading: string; onWordTap: WordTapHandler }) {
  if (sentence.includes("【")) {
    const parts = sentence.split(/【(.*?)】/);
    return (
      <>
        {parts.map((part, i) =>
          i % 2 === 1 ? (
            <HighlightedWord key={i} word={part} reading={reading} onWordTap={onWordTap} />
          ) : (
            <TappableText key={i} text={part} keyPrefix={`p${i}`} onWordTap={onWordTap} />
          )
        )}
      </>
    );
  }
  const idx = sentence.indexOf(word);
  if (idx >= 0) {
    return (
      <>
        <TappableText text={sentence.slice(0, idx)} keyPrefix="pre" onWordTap={onWordTap} />
        <HighlightedWord word={word} reading={reading} onWordTap={onWordTap} />
        <TappableText text={sentence.slice(idx + word.length)} keyPrefix="post" onWordTap={onWordTap} />
      </>
    );
  }
  return <TappableText text={sentence} keyPrefix="full" onWordTap={onWordTap} />;
}

/**
 * A special quiz round built entirely from cards you're actually struggling with
 * today — failed 3+ times today (daily_struggles) — rather than a random/weighted
 * deck pick. AI writes a sentence per word (same 【bracket】 convention as the Reading Quiz) plus
 * 4 answer choices; a correct pick still counts as a real review (updates
 * user_scores.jp_to_en), same as any other quiz. A "Clue" button reuses the existing
 * kanji mnemonic feature (confirm → /api/mnemonic → cached on the card).
 */
export default function WeakWordsQuiz({ userId, isAdmin = false, onClose }: { userId: string; isAdmin?: boolean; onClose: () => void }) {
  const { showAlert, showConfirm } = useAppAlert();
  const {user,getReadAccessToken}=useAuth();
  const accountRef=useRef(user?.id);accountRef.current=user?.id;
  const mounted=useRef(true);
  const round=useRef<ActiveRescueRound|null>(null);
  const live=useCallback(()=>mounted.current&&accountRef.current===userId,[userId]);
  const token=useCallback(()=>getReadAccessToken(userId),[getReadAccessToken,userId]);
  const [phase, setPhase] = useState<"intro" | "loading" | "quiz" | "done" | "empty">("intro");
  const [starting, setStarting] = useState(false);
  const [quizCards, setQuizCards] = useState<QuizCard[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [answerPending,setAnswerPending]=useState(false);
  const [rescueView,setRescueView]=useState<{account:string;day:string;progress:RescueProgressView}|null>(null);
  const [recurring,setRecurring]=useState<{account:string;day:string;rows:RecurringMistake[]}|null>(null);
  const [rescueError,setRescueError]=useState(false);
  const [showAllMistakes,setShowAllMistakes]=useState(false);
  const [pendingRounds,setPendingRounds]=useState(0);
  const [displayDay,setDisplayDay]=useState(singaporeDay);
  const displayDayRef=useRef(displayDay);displayDayRef.current=displayDay;
  const todayProgress=rescueView?.account===userId&&rescueView.day===displayDay?rescueView.progress:null;
  const todayMistakes=recurring?.account===userId&&recurring.day===displayDay?recurring.rows:null;
  const weakWordsCount=todayProgress?.remaining.length??null;
  const [results, setResults] = useState<{ card: QuizCard; passed: boolean; newPercent: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [backConfirm, setBackConfirm] = useState(false);
  const [usage, setUsage] = useState<AiUsageInfo | null>(null);
  const [knownWords, setKnownWords] = useState<{ japanese: string; reading: string; english: string }[]>([]);
  const [showTips, setShowTips] = useState(false);
  const [usedTip, setUsedTip] = useState(false);
  const knownConnections = (word: string): KnownConnection[] => {
    const characters = [...new Set([...word].filter((ch) => kanjiRe.test(ch)))];
    const matches: KnownConnection[] = [];
    for (const ch of characters) {
      const match = knownWords.find((known) => known.japanese !== word && known.japanese.includes(ch));
      if (match) matches.push({ ...match, shared: ch });
    }
    return matches.slice(0, 3);
  };

  const { lookup, openLookup, setEditWord, closeLookup } = useWordLookup(userId);
  const [queuedWords, setQueuedWords] = useState<Set<string>>(new Set());
  const queueWord = async (w: string) => {
    try {
      await queuePendingWords(userId, [w]);
      setQueuedWords((prev) => new Set(prev).add(w));
    } catch {
      showAlert("Couldn't queue that word — try again.");
    }
  };

  // ── Kanji mnemonic "Clue" — same generate/cache flow as Cards' Slow Reflex/Weak
  // Words rows and StudyView's own, just scoped to this quiz's local card list. ──
  const [mnemonicCard, setMnemonicCard] = useState<QuizCard | null>(null);
  const [mnemonicLoading, setMnemonicLoading] = useState(false);
  const [mnemonicError, setMnemonicError] = useState<string | null>(null);
  const {touch:routineTouch,control:routineControl}=useRoutinePractice(userId,"vocabulary",phase==="quiz"&&quizCards.length>0&&!starting&&!error&&!backConfirm&&!lookup&&!mnemonicCard&&!mnemonicLoading);
  const handleMnemonic = async (card: QuizCard) => {
    setMnemonicCard(card);
    if (card.mnemonic || mnemonicLoading) return;
    const confirmed = await showConfirm(
      `Generate a memory aid for ${card.japanese}? An AI-generated memory aid will be created.`,
      { title: "Remember this kanji?", confirmLabel: "Generate" },
    );
    if (!confirmed) { setMnemonicCard(null); return; }
    setMnemonicLoading(true);
    setMnemonicError(null);
    try {
      const res = await authedFetch("/api/mnemonic", {
        method: "POST",
        body: JSON.stringify({ japanese: card.japanese, reading: card.reading, english: card.english }),
      });
      const data = await res.json();
      if (!res.ok) { setMnemonicError(data.error || "Couldn't generate a mnemonic right now."); return; }
      const mnemonic: KanjiMnemonic = { entries: data.entries, origin: data.origin };
      await supabase.from("master_cards").update({ mnemonic }).eq("id", card.id);
      setQuizCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, mnemonic } : c)));
      setMnemonicCard((prev) => (prev && prev.id === card.id ? { ...prev, mnemonic } : prev));
    } catch {
      setMnemonicError("Couldn't generate a mnemonic right now.");
    } finally {
      setMnemonicLoading(false);
    }
  };

  const refreshUsage = () => getTodayUsage(userId, "quiz_weak_words").then(setUsage);
  useEffect(() => { refreshUsage(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Share the same scoped snapshot with Quick Actions, with one buffered
  // write per actual round and local persistence before a network attempt.
  const refreshRescue=useCallback(async()=>{
    const day=singaporeDay();if(!live())return;
    setDisplayDay(day);setPendingRounds(countPendingRescueRounds(userId));
    try{
      const progress=await readWeakRescueProgress(userId,day,token);
      if(live()&&day===singaporeDay()){setRescueView({account:userId,day,progress});setRescueError(false)}
    }catch{if(live())setRescueError(true)}
    try{const rows=await readWeakRescueRecurring(userId,day,token);if(live()&&day===singaporeDay())setRecurring({account:userId,day,rows})}catch{/* progress can still be used */}
  },[userId,token,live]);
  const flushRescue=useCallback(()=>flushWeakRescueRounds(userId,token,live).catch(()=>0),[userId,token,live]);
  const persistRound=useCallback((finished:boolean)=>{
    const active=round.current;if(!active||active.sealed)return true;
    const row=finalizeRescueRound(active.id,active.startedAt,active.answered,finished);
    if(row)try{saveWeakRescueRound(active.account,row)}catch{return false}
    active.sealed=true;round.current=null;
    return true;
  },[]);
  useEffect(()=>{
    mounted.current=true;
    const refresh=()=>{if(document.visibilityState==="visible"){void refreshRescue();void flushRescue().then(()=>{if(live())void refreshRescue()})}};
    const update=(event:Event)=>{const detail=(event as CustomEvent<{userId:string}>).detail;if(detail?.userId===userId&&live())void refreshRescue()};
    const pagehide=()=>{persistRound(false)};
    const pageshow=(event:PageTransitionEvent)=>{if(event.persisted){if(!round.current){setPhase("intro");setStarting(false);setAnswerPending(false);setBackConfirm(false)}refresh()}};
    const storageChange=(event:StorageEvent)=>{if(event.key?.startsWith("flashkado_rescue_round_v1:"+encodeURIComponent(userId)+":")){invalidateRescueRoundHistory(userId);void refreshRescue()}};
    window.addEventListener("storage",storageChange);
    window.addEventListener(WEAK_RESCUE_UPDATED,update);window.addEventListener("focus",refresh);window.addEventListener("online",refresh);window.addEventListener("pagehide",pagehide);window.addEventListener("pageshow",pageshow);
    document.addEventListener("visibilitychange",refresh);
    const tick=window.setInterval(()=>{if(document.visibilityState==="visible"&&singaporeDay()!==displayDayRef.current)refresh()},15_000);
    refresh();
    return ()=>{mounted.current=false;persistRound(false);window.clearInterval(tick);window.removeEventListener("storage",storageChange);window.removeEventListener(WEAK_RESCUE_UPDATED,update);window.removeEventListener("focus",refresh);window.removeEventListener("online",refresh);window.removeEventListener("pagehide",pagehide);window.removeEventListener("pageshow",pageshow);document.removeEventListener("visibilitychange",refresh)};
  },[userId,live,refreshRescue,flushRescue,persistRound]);
  const closeRescue=()=>{
    if(!persistRound(false)){showAlert("Couldn't save this rescue round on this device. Try leaving again.");return}
    void flushRescue();onClose();
  };

  // Warn on accidental refresh/tab-close mid-quiz — same as the other quizzes.
  useEffect(() => {
    if (phase !== "quiz") return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [phase]);

  const loadingRef = useRef(false);
  const scoringRef = useRef(false);

  const load = async () => {
    if (loadingRef.current || !live()) return;
    if (!isAdmin && usage != null && usage.remaining <= 0) {
      setError("Daily limit reached — this keeps it free for everyone. Come back tomorrow!");
      setPhase("loading");setStarting(false);
      return;
    }
    closeLookup();
    loadingRef.current = true;
    scoringRef.current = false;
    setPhase("loading");
    setCurrentIdx(0);
    setResults([]);
    setSelected(null);
    setAnswerPending(false);
    setShowTips(false);
    setUsedTip(false);
    setError(null);
    setQueuedWords(new Set());

    try {
      // Struggling today — cards failed 3+ times today (daily_struggles) and not
      // yet cleared (answered correctly in this quiz already today). The only pool
      // source now, so fetch just those card ids instead of paginating the whole deck.
      const startedAt=Date.now();
      const sgToday = studyGoalDay(startedAt);
      const progress=await readWeakRescueProgress(userId,sgToday,token);
      if(!live())return;
      const remaining=new Set(progress.remaining);
      if(!remaining.size){setPhase("empty");return}
      const { data: struggles, error: strugglesErr } = await supabase
        .from("daily_struggles")
        .select("card_id, fail_count")
        .eq("user_id", userId)
        .eq("struggle_date", sgToday)
        .gte("fail_count", DAILY_STRUGGLE_THRESHOLD)
        .is("cleared_at", null);
      if (strugglesErr) throw new Error("Could not load your cards");

      // Connections are drawn only from cards with >=70% combined accuracy,
      // the same mastery threshold used by vocabMastery in scoring.ts.
      // Fetch the learner's scores in pages to avoid the default 1,000-row limit.
      const mastered: { japanese: string; reading: string; english: string }[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data: scoreRows, error: knownErr } = await supabase
          .from("user_scores")
          .select("scores_json, master_cards!card_id(japanese, reading, english)")
          .eq("user_id", userId).range(offset, offset + 499);
        if (knownErr) { console.error("Could not load mastered connections:", knownErr); break; }
        for (const row of scoreRows ?? []) {
          const stats = row.scores_json as DeckRow["scores"] | null;
          const jp = stats?.jp_to_en;
          const en = stats?.en_to_jp;
          const total = (jp?.total ?? 0) + (en?.total ?? 0);
          const accuracy = total ? ((jp?.pass ?? 0) + (en?.pass ?? 0)) / total * 100 : 0;
          const word = (row as unknown as { master_cards?: { japanese: string; reading: string; english: string } }).master_cards;
          if (word && accuracy >= 70) mastered.push(word);
        }
        if ((scoreRows ?? []).length < 500) break;
      }
      setKnownWords(mastered);
      const eligibleStruggles = (struggles ?? []).filter((s) => remaining.has(s.card_id));
      const poolCardIds = eligibleStruggles.map((s) => s.card_id);
      const failCounts = new Map(eligibleStruggles.map((s) => [s.card_id, s.fail_count]));
      if (poolCardIds.length === 0) {
        setPhase("empty");
        return;
      }

      const { data: rows, error: rowsErr } = await supabase
        .from("user_scores")
        .select("scores_json, reflex_attempts, master_cards!card_id(id, japanese, reading, english, mnemonic)")
        .eq("user_id", userId)
        .in("card_id", poolCardIds);
      if (rowsErr) throw new Error("Could not load your cards");

      const pool: DeckRow[] = (rows ?? [])
        .map((row) => {
          const card = (row as unknown as { master_cards?: DeckRow }).master_cards;
          if (!card) return null;
          const s = (row.scores_json as DeckRow["scores"]) || { jp_to_en: { pass: 0, fail: 0, total: 0, percent: 0 }, en_to_jp: { pass: 0, fail: 0, total: 0, percent: 0 } };
          return { ...card, scores: s, reflex_attempts: (row.reflex_attempts as number) ?? 0, todayFails: failCounts.get(card.id) ?? 0 };
        })
        .filter((c): c is DeckRow => c !== null);

      if (pool.length === 0) {
        setPhase("empty");
        return;
      }

      // Prioritize repeated failures today, then low recognition accuracy.
      // Randomize only exact ties so persistent trouble words aren't buried.
      const pick = [...pool].map((card) => ({ card, tie: Math.random() }))
        .sort((a, b) => b.card.todayFails - a.card.todayFails ||
          (a.card.scores?.jp_to_en?.percent ?? 0) - (b.card.scores?.jp_to_en?.percent ?? 0) ||
          a.tie - b.tie)
        .slice(0, Math.min(POOL_SIZE, pool.length)).map(({ card }) => card);

      if(!live())return;
      if(sgToday!==singaporeDay())throw Error("A new Singapore day has started. Reopen the quiz to use today’s rescue pool.");
      const res = await authedFetch("/api/quiz/weak-words", {
        method: "POST",
        body: JSON.stringify({ cards: pick.map((c) => ({ japanese: c.japanese, reading: c.reading, english: c.english })) }),
      });

      refreshUsage();
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to generate quiz");
      }
      const { questions } = await res.json();
      const byIdx = new Map<number, { sentence_jp: string; sentence_en: string; choices: string[]; answer: string; explanation: string }>(
        (questions ?? []).map((q: { id: number } & Record<string, unknown>) => [q.id, q as never])
      );

      const merged: QuizCard[] = pick
        .map((card, idx) => {
          const q = byIdx.get(idx);
          if (!q) return null;
          return { ...card, sentence_jp: q.sentence_jp, sentence_en: q.sentence_en, choices: q.choices, answer: q.answer, explanation: q.explanation };
        })
        .filter((c): c is QuizCard => c !== null);

      if (merged.length === 0) {
        setError("Couldn't generate a quiz for these words. Please try again.");
        return;
      }

      if(!live())return;
      if(sgToday!==singaporeDay())throw Error("A new Singapore day has started. Reopen the quiz to use today’s rescue pool.");
      round.current={account:userId,id:crypto.randomUUID(),startedAt,day:sgToday,answered:[]};
      setQuizCards(merged);
      setPhase("quiz");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      loadingRef.current = false;
      if(live())setStarting(false);
    }
  };

  const handleAnswer = async (choice: string) => {
    routineTouch();
    if (selected !== null || scoringRef.current || !live() || !round.current) return;
    scoringRef.current = true;
    setAnswerPending(true);
    setSelected(choice);

    const card = quizCards[currentIdx];
    const passed = choice === card.answer;
    const activeRound=round.current;
    activeRound.answered.push(passed?{cardId:card.id}:{cardId:card.id,wrongChoice:choice});
    // Assisted answers still count as quiz attempts, but never silently clear
    // a struggling word or imply that it was recalled without help.
    const old = card.scores?.jp_to_en || { pass: 0, fail: 0, total: 0, percent: 0 };
    const newPass = passed ? old.pass + 1 : old.pass;
    const newFail = !passed ? old.fail + 1 : old.fail;
    const newTotal = old.total + 1;
    const newPercent = Math.round((newPass / newTotal) * 100);

    try {
    await supabase.from("user_scores").upsert({
      user_id: userId,
      card_id: card.id,
      scores_json: { ...card.scores, jp_to_en: { pass: newPass, fail: newFail, total: newTotal, percent: newPercent } },
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id,card_id" });

    // Same fire-and-forget "what did I get wrong today" log StudyView's Fail grade
    // writes — this card was already pulled from that same signal, so missing it
    // again here should count the same as missing it in a normal review.
    if (!passed && live() && round.current===activeRound) {
      supabase.rpc("record_daily_struggle", { target_user_id: userId, target_card_id: card.id })
        .then(({ error }) => { if (error) console.error("Error recording daily struggle:", error); else signalWeakWordsMutation(userId,undefined,false); });
    }
    // Do not clear after a single lucky correct guess. The daily failure log
    // remains eligible for another rescue quiz until the next day.

    if(live()&&round.current===activeRound)setResults((prev) => [...prev, { card, passed, newPercent }]);
    } catch {if(live()&&round.current===activeRound)showAlert("Couldn't update the score. You can leave the round and retry later.")} finally {if(live()&&round.current===activeRound)setAnswerPending(false)}
  };

  const goNext = () => {
    if(answerPending||!round.current||!live())return;
    if(currentIdx+1>=quizCards.length){
      if(round.current.answered.length!==quizCards.length||results.length!==quizCards.length)return;
      if(!persistRound(true)){showAlert("Couldn’t save your rescue progress. Please try Finish again.");return}
      setPhase("done");void flushRescue();void refreshRescue();
      return;
    }
    if(results.length!==currentIdx+1)return;
    setCurrentIdx((i) => i + 1);
    setSelected(null);
    setShowTips(false);
    setUsedTip(false);
    scoringRef.current = false;
  };

  function renderRescueProgress(){
    return <div className="w-full space-y-3 text-left">
      <div className="rounded-2xl border border-indigo-100 bg-white p-4 space-y-2">
        <div className="flex justify-between items-center"><p className="font-black text-sm text-slate-800">Today’s Rescue</p>{todayProgress&&<p className="font-black text-xs text-indigo-600">{todayProgress.practised} / {todayProgress.total}</p>}</div>
        {todayProgress?<><div className="h-2 bg-slate-100 rounded-full overflow-hidden" role="progressbar" aria-label="Today's rescue" aria-valuenow={todayProgress.practised} aria-valuemin={0} aria-valuemax={Math.max(1,todayProgress.total)}><div className="h-full rounded-full bg-indigo-500" style={{width:todayProgress.percent+"%"}}/></div>
          <p className="text-xs text-slate-500">{todayProgress.remaining.length?todayProgress.remaining.length+" words remaining":todayProgress.total?"All today’s rescue words practised.":"No struggling words today."}</p>
          {todayProgress.pending>0&&<p className="text-[10px] text-amber-700">{todayProgress.pending} device-only or waiting to sync</p>}
        </>:<p className="text-xs text-slate-500">{rescueError?"Progress unavailable — retry when online.":"Loading rescue progress…"}</p>}
        {pendingRounds>0&&<p className="text-[10px] font-bold text-amber-700">{pendingRounds} saved round{pendingRounds===1?"":"s"} waiting to sync</p>}
        {rescueError&&<button type="button" className="text-xs font-bold text-indigo-600 underline" onClick={()=>{void flushRescue();void refreshRescue()}}>Retry progress</button>}
      </div>
      <div className="rounded-2xl border border-amber-100 bg-white p-4 space-y-2">
        <p className="font-black text-sm text-slate-800">Recurring Mistakes <span className="font-medium text-slate-400 text-[10px]">Last 30 days</span></p>
        {todayMistakes===null?<p className="text-xs text-slate-500">Saved mistakes unavailable or loading.</p>:todayMistakes.length===0?<p className="text-xs text-slate-500">No repeated wrong choices yet.</p>:todayMistakes.slice(0,showAllMistakes?12:3).map(row=><div key={row.card_id+":"+row.choice} className="rounded-xl bg-amber-50 p-3">
          <button type="button" onClick={e=>openLookup(row.japanese,row.reading,e)} className="text-sm text-left font-bold text-slate-800 underline">{row.japanese} <span className="font-medium text-xs text-slate-500">{row.reading}</span></button>
          <p className="text-xs text-slate-700">Meaning: {row.english}</p><p className="text-xs text-amber-800">Often chose: {row.choice} · {row.attempts} recorded rounds</p>
        </div>)}
        {todayMistakes&&todayMistakes.length>3&&<button className="text-xs font-bold text-indigo-600" type="button" onClick={()=>setShowAllMistakes(v=>!v)}>{showAllMistakes?"Show less":"See more"}</button>}
        <p className="text-[10px] text-slate-400">Only actual wrong choices in saved rounds; today’s progress resets daily.</p>
      </div>
    </div>;
  }
  const passedCount = results.filter((r) => r.passed).length;
  const currentCard = quizCards[currentIdx];
  if(user?.id!==userId)return null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-[300] bg-slate-50 flex flex-col"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 bg-white shrink-0">
        <button
          onClick={() => (phase === "intro" || phase === "done" || phase === "empty" ? closeRescue() : setBackConfirm(true))}
          className="flex items-center gap-0.5 text-slate-400 hover:text-slate-700 active:scale-90 transition-all"
        >
          <ChevronLeft size={14} />
          <span className="text-[9px] font-black uppercase tracking-widest">Back</span>
        </button>
        <div className="flex items-center gap-2">
          <span className="text-base">😓</span>
          <span className="font-black text-[11px] uppercase tracking-widest text-slate-700">Weak Words Quiz</span>
        </div>
        <div className="w-[60px]" />
      </div>

      {routineControl}
      {/* Intro */}
      {phase === "intro" && (
        <div className="flex-1 flex flex-col items-center justify-start px-6 py-8 max-w-lg mx-auto w-full text-center gap-5 overflow-y-auto">
          <span className="text-5xl">😓</span>
          <div>
            <h2 className="text-xl font-black text-slate-900 mb-2">Review your weak words</h2>
            <p className="text-slate-500 font-medium text-sm leading-relaxed">
              Prioritizes words you keep failing today, quizzes them in AI-written sentences,
              and shows Memory Rescue after a missed answer. One lucky correct answer
              won&apos;t remove a word from today&apos;s rescue pool.
            </p>
          </div>
          {renderRescueProgress()}
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">Up to {POOL_SIZE} questions · ~3–5 min</p>
          {!isAdmin && usage != null && usage.remaining <= 0 && (
            <p className="text-rose-400 font-black uppercase tracking-widest text-[10px]">
              Daily limit reached — come back tomorrow!
            </p>
          )}
          {weakWordsCount === 0 && (
            <p className="text-slate-400 font-black uppercase tracking-widest text-[10px]">
              Today’s rescue is complete, or no words need rescue yet.
            </p>
          )}
          <button
            onClick={() => { setStarting(true); load(); }}
            disabled={starting || weakWordsCount === null || weakWordsCount === 0 || (!isAdmin && usage != null && usage.remaining <= 0)}
            className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all shadow-sm disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {starting ? <Loader2 size={14} className="animate-spin" /> : null}
            {starting ? "Please wait…" : "Start Quiz"}
          </button>
        </div>
      )}

      {/* Nothing to review */}
      {phase === "empty" && (
        <div className="flex-1 flex flex-col items-center justify-start overflow-y-auto gap-5 px-8 py-6 text-center">
          <span className="text-5xl">🎉</span>
          <p className="text-slate-700 font-black text-base">Nothing to review right now!</p>
          <p className="text-slate-400 font-medium text-sm leading-relaxed">No rescue words remaining today.</p>
          {renderRescueProgress()}
          <button onClick={closeRescue} className="px-6 py-3 bg-indigo-600 text-white rounded-2xl font-black text-[11px] uppercase tracking-widest active:scale-95 transition-all">
            Close
          </button>
        </div>
      )}

      {/* Loading */}
      {phase === "loading" && !error && (
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <div className="w-9 h-9 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-slate-400 font-black text-[10px] uppercase tracking-widest">Finding your weak words…</p>
          <p className="text-slate-300 font-bold text-[10px]">Please wait, this can take a few seconds</p>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="flex-1 flex flex-col items-center justify-center gap-5 px-8 text-center">
          <span className="text-5xl">😓</span>
          <p className="text-slate-600 font-bold text-sm">{error}</p>
          <button onClick={closeRescue} className="px-6 py-3 bg-indigo-600 text-white rounded-2xl font-black text-[11px] uppercase tracking-widest active:scale-95 transition-all">
            Close
          </button>
        </div>
      )}

      {/* Quiz */}
      {phase === "quiz" && currentCard && (
        <div className="flex-1 flex flex-col px-5 py-5 max-w-lg mx-auto w-full min-h-0">
          <div className="mb-5 shrink-0">
            <div className="flex justify-between items-center mb-2">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">{currentIdx + 1} / {quizCards.length}</span>
              <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500">{passedCount} correct</span>
            </div>
            <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
              <motion.div
                className="h-full bg-indigo-500 rounded-full"
                animate={{ width: `${(currentIdx / quizCards.length) * 100}%` }}
                transition={{ duration: 0.3 }}
              />
            </div>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={currentIdx}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.18 }}
              className="flex-1 flex flex-col gap-3 min-h-0 overflow-y-auto"
            >
              <div className="bg-white rounded-3xl border border-slate-100 shadow-sm px-6 py-5">
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">What does the highlighted word mean?</p>
                  {kanjiRe.test(currentCard.japanese) && (
                    <button
                      onClick={() => handleMnemonic(currentCard)}
                      aria-label="Clue"
                      className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-amber-600 bg-amber-50 border border-amber-100 px-2 py-1 rounded-full active:scale-95 transition-all shrink-0"
                    >
                      <Lightbulb size={11} /> Clue
                    </button>
                  )}
                </div>
                <p className="text-xl leading-relaxed text-slate-800 font-medium">
                  <HighlightedSentence sentence={currentCard.sentence_jp} word={currentCard.japanese} reading={currentCard.reading} onWordTap={openLookup} />
                </p>
              </div>

              <div className="rounded-2xl border border-indigo-100 bg-white p-3">
                <button type="button" onClick={() => { setShowTips((v) => !v); if (!showTips && selected === null) setUsedTip(true); }}
                  className="w-full flex items-center justify-between text-xs font-black text-indigo-700">
                  <span className="flex items-center gap-2"><Lightbulb size={14} /> {showTips ? "Hide Memory Tips" : "Need help? Memory Tips"}</span>
                  <span>{showTips ? "−" : "+"}</span>
                </button>
                {showTips && (
                  <div className="mt-3 pt-3 border-t border-indigo-100 space-y-2 text-sm text-slate-700">
                    <p className="font-bold text-slate-900">{currentCard.japanese}（{currentCard.reading}）— {currentCard.english}</p>
                    {knownConnections(currentCard.japanese).length > 0 && (
                      <div className="rounded-xl bg-emerald-50 p-3 space-y-1">
                        <p className="text-xs font-black text-emerald-800">From your mastered words</p>
                        {knownConnections(currentCard.japanese).map((known) => (
                          <p key={known.shared} className="text-xs"><strong>{known.shared}</strong> in {known.japanese}（{known.reading}）— {known.english}</p>
                        ))}
                      </div>
                    )}
                    {knownConnections(currentCard.japanese).length > 0 && (
                    <div className="border-t border-amber-200 pt-2 space-y-1">
                      <p className="text-xs font-black text-amber-900">Connect to mastered words</p>
                      {knownConnections(currentCard.japanese).map((known) => (
                        <p key={known.shared} className="text-xs text-amber-900"><strong>{known.shared}</strong> → {known.japanese}（{known.reading}）— {known.english}</p>
                      ))}
                    </div>
                  )}
                  {currentCard.mnemonic?.entries?.map((entry) => (
                      <p key={entry.character} className="text-xs"><strong>{entry.character}</strong>: {entry.story}</p>
                    ))}
                    <p className="text-xs text-slate-500">Tips reveal the answer. Try recalling it before choosing; assisted answers are not independent recall.</p>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                {currentCard.choices.map((choice) => {
                  const answered = selected !== null;
                  let style = "bg-white border-slate-200 text-slate-700 hover:bg-slate-50";
                  if (answered) {
                    if (choice === currentCard.answer) style = "bg-emerald-50 border-emerald-400 text-emerald-700";
                    else if (choice === selected) style = "bg-rose-50 border-rose-400 text-rose-700";
                    else style = "bg-white border-slate-200 text-slate-400";
                  }
                  return (
                    <button
                      key={choice}
                      disabled={answered}
                      onClick={() => handleAnswer(choice)}
                      className={`px-4 py-4 rounded-2xl border-2 text-sm font-bold text-left transition-all ${style}`}
                    >
                      {choice}
                    </button>
                  );
                })}
              </div>

              {selected !== null && (
                <div className={`rounded-2xl p-4 text-sm ${selected === currentCard.answer ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                  <p className="font-black mb-1 flex items-center gap-2">
                    {selected === currentCard.answer ? "✓ Correct!" : `✗ Answer: ${currentCard.answer}`}
                    <span
                      className="text-sm font-black text-slate-700 cursor-pointer active:opacity-60 transition-opacity"
                      onClick={(e) => openLookup(currentCard.japanese, currentCard.reading, e)}
                    >
                      ({currentCard.japanese})
                    </span>
                  </p>
                  {usedTip && <p className="text-xs font-semibold mb-1">Assisted with Memory Tips</p>}
                  <p className="text-xs leading-relaxed">{currentCard.explanation}</p>
                  <p className="text-xs italic opacity-70 mt-1.5">{currentCard.sentence_en}</p>
                </div>
              )}

              {selected !== null && selected !== currentCard.answer && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-2 text-sm">
                  <p className="font-black text-amber-900 flex items-center gap-2"><Lightbulb size={15} /> Memory Rescue</p>
                  <p className="font-bold text-lg text-slate-900">{currentCard.japanese} <span className="text-sm font-normal text-slate-500">（{currentCard.reading}）</span></p>
                  <p className="font-semibold text-amber-900">{currentCard.english}</p>
                  <p className="text-slate-700">{currentCard.sentence_jp.replaceAll("【", "").replaceAll("】", "")}</p>
                  <p className="text-xs text-slate-600">{currentCard.sentence_en}</p>
                  <div className="rounded-xl bg-white/70 border border-amber-200 p-3 space-y-1 text-xs text-slate-700">
                    <p className="font-black text-amber-900">Mistake comparison</p>
                    <p>Your choice: {selected}</p>
                    <p>Correct meaning: {currentCard.answer}</p>
                    {todayMistakes?.some(p=>p.card_id===currentCard.id&&p.choice===normalizeRescueChoice(selected??"")) && <p className="font-bold text-amber-900">This choice is also in your recurring mistakes.</p>}
                    <p>Compare these meanings and the Japanese example. A wrong choice alone does not prove whether the problem was kanji, reading, or vocabulary recall.</p>
                  </div>
                  {knownConnections(currentCard.japanese).length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-white/70 p-3 space-y-1">
                      <p className="text-xs font-black text-amber-900">Related mastered words</p>
                      {knownConnections(currentCard.japanese).map(known => <p key={known.shared} className="text-xs text-slate-700">{known.shared} → {known.japanese}（{known.reading}）— {known.english}</p>)}
                    </div>
                  )}
                  {currentCard.mnemonic?.entries?.map((entry) => (
                    <div key={entry.character} className="border-t border-amber-200 pt-2 text-xs text-amber-900">
                      <p className="font-bold">{entry.character} — {entry.radicals}</p>
                      <p>{entry.story}</p>
                    </div>
                  ))}
                  {kanjiRe.test(currentCard.japanese) && !currentCard.mnemonic && (
                    <button onClick={() => handleMnemonic(currentCard)} className="text-xs font-bold text-amber-800 underline">Show kanji memory clue</button>
                  )}
                  <p className="text-xs font-semibold text-amber-800">Read the sentence once, hide the answer mentally, and try recalling the meaning before continuing. This word stays in your rescue pool today.</p>
                </div>
              )}

              <div className="mt-auto shrink-0 pb-safe pt-2">
                {selected !== null && (
                  <button
                    onClick={goNext}
                    disabled={answerPending||results.length!==currentIdx+1}
                    className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all shadow-sm"
                  >
                    {currentIdx + 1 >= quizCards.length ? "Finish" : "Next"}
                  </button>
                )}
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      )}

      {/* Done */}
      {phase === "done" && (
        <div className="flex-1 flex flex-col items-center overflow-y-auto px-6 py-8 max-w-lg mx-auto w-full">
          <motion.div
            initial={{ scale: 0.85, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 300, damping: 22 }}
            className="text-center mb-8 w-full"
          >
            <div className="text-6xl mb-4">{passedCount >= results.length * 0.8 ? "🏆" : passedCount >= results.length * 0.5 ? "💪" : "📚"}</div>
            <h2 className="text-4xl font-black text-slate-900 mb-1">
              {passedCount}<span className="text-slate-300 font-bold text-2xl"> / {results.length}</span>
            </h2>
            <p className="text-slate-400 font-black uppercase tracking-widest text-[10px] mt-1">scores updated</p>
          </motion.div>

          {results.filter((r) => !r.passed).length > 0 && (
            <div className="w-full bg-white rounded-3xl border border-slate-100 shadow-sm px-5 py-4 mb-6">
              <p className="text-[9px] font-black uppercase tracking-widest text-rose-400 mb-3">
                Review these · {results.filter((r) => !r.passed).length} missed
              </p>
              <div className="flex flex-col divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {results.filter((r) => !r.passed).map((r, i) => (
                  <div key={i} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-base leading-relaxed text-slate-800 font-medium mb-1.5">
                      <HighlightedSentence sentence={r.card.sentence_jp} word={r.card.japanese} reading={r.card.reading} onWordTap={() => {}} />
                    </p>
                    <p className="text-xs text-slate-500 italic mb-2">{r.card.sentence_en}</p>
                    <span className="text-[10px] font-black text-rose-600 bg-rose-50 border border-rose-100 px-2 py-0.5 rounded-full">
                      {r.card.japanese} · {r.card.answer}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {renderRescueProgress()}
          <div className="flex gap-3 w-full mt-4">
            <button onClick={closeRescue} className="flex-1 py-4 bg-slate-100 text-slate-600 rounded-2xl font-black uppercase tracking-widest text-[10px] active:scale-95 transition-all">
              Done
            </button>
            {!isAdmin && usage != null && usage.remaining <= 0 ? (
              <div className="flex-1 py-4 bg-slate-100 text-slate-400 rounded-2xl font-black uppercase tracking-widest text-[10px] text-center">
                Limit reached
              </div>
            ) : (
              <button onClick={load} disabled={weakWordsCount===0} className="flex-1 py-4 bg-indigo-600 disabled:opacity-40 text-white rounded-2xl font-black uppercase tracking-widest text-[10px] active:scale-95 transition-all shadow-sm">
                Play Again
              </button>
            )}
          </div>
        </div>
      )}

      {/* Leave confirmation */}
      {backConfirm && (
        <>
          <div className="fixed inset-0 z-40 bg-black/20" onClick={() => setBackConfirm(false)} />
          <div
            className="fixed bottom-0 left-0 right-0 z-50 bg-white rounded-t-3xl shadow-2xl border-t border-slate-100 p-5"
            style={{ paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))" }}
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-base font-black text-slate-800 mb-1">Leave the quiz?</p>
            <p className="text-xs text-slate-500 leading-relaxed mb-4">This counts as one of today&apos;s quiz slots. You&apos;ll need to generate a new quiz when you return.</p>
            <div className="flex gap-3">
              <button onClick={() => setBackConfirm(false)} className="flex-1 py-3.5 bg-slate-100 text-slate-600 rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all">
                Cancel
              </button>
              <button onClick={closeRescue} className="flex-1 py-3.5 bg-indigo-600 text-white rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all shadow-sm">
                Leave
              </button>
            </div>
          </div>
        </>
      )}

      {/* Word lookup — queues into pending_words (Add Cards' Queue tab), not straight
          into the deck, same as Translate. */}
      {lookup && (
        <WordLookupSheet
          lookup={lookup}
          onClose={closeLookup}
          onEditWord={setEditWord}
          onAdd={(w) => queueWord(w)}
          isAdded={(w) => queuedWords.has(w)}
          addLabel="Add to List"
          addIcon={<List size={11} />}
        />
      )}

      {/* Mnemonic ("Clue") sheet — same content/style as Cards'/StudyView's own */}
      {mnemonicCard && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[320] bg-black/40"
            onClick={() => setMnemonicCard(null)}
          />
          <motion.div
            initial={{ y: 60, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 60, opacity: 0 }}
            transition={{ type: "spring", stiffness: 320, damping: 28 }}
            className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[321] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border-t sm:border border-slate-100 p-6 w-full sm:max-w-sm max-h-[80vh] overflow-y-auto"
            style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <Lightbulb size={16} className="text-amber-500" />
                <p className="text-slate-800 font-black text-sm uppercase tracking-tight">Remember {mnemonicCard.japanese}</p>
              </div>
              <button onClick={() => setMnemonicCard(null)} className="text-slate-300 hover:text-slate-500 shrink-0">
                <X size={18} />
              </button>
            </div>

            {mnemonicLoading && (
              <div className="flex items-center gap-2 text-sm text-slate-400 py-6 justify-center">
                <Loader2 size={16} className="animate-spin" />
                <span>Thinking of a way to remember it…</span>
              </div>
            )}

            {!mnemonicLoading && mnemonicError && (
              <p className="text-center text-rose-500 text-xs font-bold py-6">{mnemonicError}</p>
            )}

            {!mnemonicLoading && !mnemonicError && mnemonicCard.mnemonic && (
              <div className="space-y-4">
                {mnemonicCard.mnemonic.entries.map((entry, i) => (
                  <div key={i} className="bg-slate-50 rounded-2xl p-4">
                    <p className="text-3xl font-black text-slate-800 mb-1">{entry.character}</p>
                    <p className="text-[10px] font-black uppercase tracking-widest text-indigo-500 mb-1.5">{entry.radicals}</p>
                    <p className="text-sm text-slate-600 leading-snug">{entry.story}</p>
                  </div>
                ))}
                {mnemonicCard.mnemonic.origin && (
                  <p className="text-xs text-slate-400 italic leading-snug pt-1">{mnemonicCard.mnemonic.origin}</p>
                )}
              </div>
            )}
          </motion.div>
        </>
      )}
    </motion.div>
  );
}
