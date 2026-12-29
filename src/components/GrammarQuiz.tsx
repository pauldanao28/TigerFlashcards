"use client";
import {startRoutineRound,completeRoutineRound,type RoutineRound} from "@/lib/routineCountRound";
import { useState, useRef, useCallback, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { notifyFriendsQuizDone } from "@/lib/push";
import { X, ChevronLeft, Loader2, List } from "lucide-react";
import { grammarPatternScore, dailySessionWeight, jlptLevel } from "@/lib/scoring";
import LevelUpModal from "@/components/LevelUpModal";
import { authedFetch } from "@/lib/authedFetch";
import { getTodayUsage, AiUsageInfo } from "@/lib/aiUsage";
import { useAppAlert } from "@/context/AlertContext";
import TappableText, { stripFurigana } from "@/components/TappableText";
import WordLookupSheet from "@/components/WordLookupSheet";
import { useWordLookup } from "@/hooks/useWordLookup";
import { skipDeckDuplicates } from "@/lib/duplicates";

const GRAMMAR_DAILY_KEY = "flashkado-grammar-quiz-daily";
function getGrammarDailyCount(): number {
  const today = new Date().toLocaleDateString("en-CA");
  try {
    const s = localStorage.getItem(GRAMMAR_DAILY_KEY);
    if (!s) return 0;
    const { date, count } = JSON.parse(s);
    return date === today ? (count as number) : 0;
  } catch { return 0; }
}
function incrementGrammarDailyCount(): void {
  const today = new Date().toLocaleDateString("en-CA");
  localStorage.setItem(GRAMMAR_DAILY_KEY, JSON.stringify({ date: today, count: getGrammarDailyCount() + 1 }));
}

const JLPT_ORDER = ["N5", "N4", "N3", "N2", "N1"] as const;
type JlptLevel = (typeof JLPT_ORDER)[number];
const MASTERY_MIN_ATTEMPTS = 3;
const MASTERY_MIN_PERCENT = 67;
const PATTERNS_PER_ROUND = 20;

interface GrammarPattern {
  id: string;
  pattern: string;
  meaning: string;
  jlpt_level: JlptLevel;
  example_jp: string | null;
}
interface PatternScoreRow {
  pattern_id: string;
  pass: number;
  fail: number;
  total: number;
  percent: number;
}
const isMastered = (row?: PatternScoreRow) =>
  !!row && row.total >= MASTERY_MIN_ATTEMPTS && row.percent >= MASTERY_MIN_PERCENT;

interface GrammarQuizProps {
  userId: string;
  onClose: () => void;
}

type Phase = "intro" | "loading" | "quiz" | "done";

type QuizQuestion =
  | { type: "grammar"; pattern_id: string; sentence: string; blank_hint: string; choices: string[]; answer: string; explanation: string }
  | { type: "reading"; pattern_id: string; japanese: string; choices: string[]; answer: string; explanation: string }
  | { type: "writing"; pattern_id: string; english: string; answer: string; hint?: string; explanation: string };

export default function GrammarQuiz({ userId, onClose }: GrammarQuizProps) {
  const { showAlert } = useAppAlert();
  const [phase, setPhase] = useState<Phase>("intro");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [writingInput, setWritingInput] = useState("");
  const [writingSubmitted, setWritingSubmitted] = useState(false);
  const [score, setScore] = useState(0);
  const [wrong, setWrong] = useState<{ mistake: string; correct: string; reason: string }[]>([]);
  const routineRound=useRef<RoutineRound|null>(null);
  const grammarScoreRef = useRef<number>(0);
  const [currentLevel, setCurrentLevel] = useState<JlptLevel>("N5");
  const [levelProgress, setLevelProgress] = useState<{ mastered: number; total: number }>({ mastered: 0, total: 0 });
  const [skillScore, setSkillScore] = useState<{ from: number; to: number } | null>(null);
  const [levelUp, setLevelUp] = useState<{ from: string; to: string } | null>(null);
  const [usage, setUsage] = useState<AiUsageInfo | null>(null);
  const refreshUsage = useCallback(() => {
    getTodayUsage(userId, "quiz_grammar").then(setUsage);
  }, [userId]);
  useEffect(() => { refreshUsage(); }, [refreshUsage]);
  const [animatedScore, setAnimatedScore] = useState(0);
  const [animatedPct, setAnimatedPct] = useState(0);

  useEffect(() => {
    if (phase !== "done" || questions.length === 0) { setAnimatedPct(0); return; }
    const target = Math.round((score / questions.length) * 100);
    let current = 0;
    const step = Math.max(1, Math.ceil(target / 30));
    const timer = setInterval(() => {
      current = Math.min(current + step, target);
      setAnimatedPct(current);
      if (current >= target) clearInterval(timer);
    }, 30);
    return () => clearInterval(timer);
  }, [phase, score, questions]);

  useEffect(() => {
    if (!skillScore) return;
    setAnimatedScore(skillScore.from);
    let current = skillScore.from;
    const target = skillScore.to;
    const step = Math.max(1, Math.ceil((target - current) / 40));
    const timer = setInterval(() => {
      current = Math.min(current + step, target);
      setAnimatedScore(current);
      if (current >= target) clearInterval(timer);
    }, 30);
    return () => clearInterval(timer);
  }, [skillScore]);

  // Intro-screen snapshot of current unlocked level + mastery progress.
  useEffect(() => {
    (async () => {
      const [{ data: patterns }, { data: scores }] = await Promise.all([
        supabase.from("grammar_patterns").select("id, jlpt_level"),
        supabase.from("user_grammar_scores").select("pattern_id, pass, fail, total, percent").eq("user_id", userId),
      ]);
      const scoreMap = new Map((scores ?? []).map(s => [s.pattern_id, s as PatternScoreRow]));
      const byLevel = new Map<JlptLevel, { id: string }[]>();
      (patterns ?? []).forEach((p) => {
        const level = p.jlpt_level as JlptLevel;
        if (!byLevel.has(level)) byLevel.set(level, []);
        byLevel.get(level)!.push(p);
      });

      // Walk N5→N1: stop at the first level with unmastered patterns. Levels with no
      // seeded content yet are skipped (vacuously "mastered") so progression doesn't
      // stall waiting for content, but also doesn't unlock an empty level — if every
      // seeded level clears, stay at the highest one that actually has patterns.
      let finalLevel: JlptLevel = "N5";
      for (const level of JLPT_ORDER) {
        const atLevel = byLevel.get(level) ?? [];
        if (atLevel.length === 0) continue;
        finalLevel = level;
        if (!atLevel.every((p) => isMastered(scoreMap.get(p.id)))) break;
      }

      setCurrentLevel(finalLevel);
      const atFinal = byLevel.get(finalLevel) ?? [];
      const masteredCount = atFinal.filter((p) => isMastered(scoreMap.get(p.id))).length;
      setLevelProgress({ mastered: masteredCount, total: atFinal.length });
    })();
  }, [userId]);

  const pendingWritesRef = useRef<Set<Promise<void>>>(new Set());

  const recordPatternResult = useCallback((patternId: string, correct: boolean) => {
    const p = (async () => {
      const { data: existing } = await supabase.from("user_grammar_scores")
        .select("pass, fail, total").eq("user_id", userId).eq("pattern_id", patternId).maybeSingle();
      const pass = (existing?.pass ?? 0) + (correct ? 1 : 0);
      const fail = (existing?.fail ?? 0) + (correct ? 0 : 1);
      const total = (existing?.total ?? 0) + 1;
      const percent = Math.round((pass / total) * 100);
      await supabase.from("user_grammar_scores").upsert(
        { user_id: userId, pattern_id: patternId, pass, fail, total, percent, updated_at: new Date().toISOString() },
        { onConflict: "user_id,pattern_id" }
      );
    })();
    pendingWritesRef.current.add(p);
    p.finally(() => pendingWritesRef.current.delete(p));
  }, [userId]);

  // Warn on accidental refresh/tab-close mid-quiz — progress lives only in React state
  // and a lost quiz still burns one of today's limited slots.
  useEffect(() => {
    if (phase !== "quiz") return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [phase]);

  // Word list
  const [wordList, setWordList] = useState<string[]>([]);
  const [showList, setShowList] = useState(false);
  const [batchAdding, setBatchAdding] = useState(false);
  const [addedSummary, setAddedSummary] = useState<any[]>([]);
  const [showSummary, setShowSummary] = useState(false);
  const [defaultDeckId, setDefaultDeckId] = useState<string | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const WORD_LIST_KEY = `flashkado-word-list-${userId}`;

  // Tooltip
  const { lookup, openLookup, setEditWord, closeLookup } = useWordLookup(userId);

  // Back confirm
  const [backConfirm, setBackConfirm] = useState(false);

  useEffect(() => {
    supabase.from("decks").select("id").eq("user_id", userId).eq("is_default", true).single()
      .then(({ data }) => { if (data) setDefaultDeckId(data.id); });
  }, [userId]);

  useEffect(() => {
    supabase.from("profiles").select("pending_words").eq("id", userId).maybeSingle()
      .then(({ data }) => {
        // The DB is always the source of truth — an empty list here means the user
        // cleared it (or never had one), not that a save failed. localStorage is only
        // ever written FROM the DB (a display cache), never read back INTO it — reading
        // it back used to resurrect stale/cleared words from a previous session.
        const dbWords: string[] = data?.pending_words ?? [];
        setWordList(dbWords);
        localStorage.setItem(WORD_LIST_KEY, JSON.stringify(dbWords));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const syncWordList = useCallback((newList: string[]) => {
    setWordList(newList);
    localStorage.setItem(WORD_LIST_KEY, JSON.stringify(newList));
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => {
      supabase.from("profiles").update({ pending_words: newList }).eq("id", userId);
    }, 1000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const flushWordList = useCallback((newList: string[] = wordList) => {
    setWordList(newList);
    localStorage.setItem(WORD_LIST_KEY, JSON.stringify(newList));
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    supabase.from("profiles").update({ pending_words: newList }).eq("id", userId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, wordList]);

  const handleWordClick = openLookup;

  const addListToDeck = async (text: string) => {
    const words = [...new Set(text.split("\n").map(w => w.trim()).filter(Boolean))];
    if (!words.length || !defaultDeckId) return;
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    setBatchAdding(true);

    const performLinking = async (rawIds: string[]) => {
      // Skip duplicates of cards already in the deck (みず when 水 is there) — lib/duplicates
      const { ids: cardIds } = await skipDeckDuplicates(defaultDeckId, rawIds);
      if (cardIds.length === 0) return;
      await Promise.all([
        supabase.from("deck_cards").upsert(cardIds.map(id => ({ deck_id: defaultDeckId, card_id: id })), { onConflict: "deck_id,card_id" }),
        supabase.from("user_scores").upsert(cardIds.map(id => ({ user_id: userId, card_id: id, scores_json: { jp_to_en: { pass: 0, fail: 0, total: 0, percent: 0 }, en_to_jp: { pass: 0, fail: 0, total: 0, percent: 0 } } })), { onConflict: "user_id,card_id" }),
      ]);
    };

    let allProcessed: any[] = [];
    const succeededWords = new Set<string>();
    try {
      const { data: existing } = await supabase.from("master_cards").select("*").in("japanese", words);
      if (existing?.length) {
        await performLinking(existing.map((c: any) => c.id));
        allProcessed = [...existing];
        existing.forEach((c: any) => succeededWords.add(c.japanese));
      }

      const existingSet = new Set(existing?.map((c: any) => c.japanese) ?? []);
      const wordsForAI = words.filter(w => !existingSet.has(w));

      if (wordsForAI.length > 0) {
        try {
          const res = await authedFetch("/api/generate", { method: "POST", body: JSON.stringify({ words: wordsForAI }) });
          if (!res.ok) throw new Error(res.status === 429 ? "LIMIT_REACHED" : "AI error");
          const items = await res.json();
          const itemsArray = Array.isArray(items) ? items : [items];
          const seen = new Set<string>();
          const deduped = itemsArray
            .map((item: any) => ({ japanese: String(item.japanese).trim(), reading: String(item.reading || "").replace(/[a-zA-Z\s]/g, ""), english: String(item.english || "").trim(), partOfSpeech: String(item.partOfSpeech || "noun").trim().toLowerCase(), jlpt_level: item.jlpt_level ?? null, exampleSentence: item.exampleSentence || { jp: "", en: "" }, te_form: item.te_form ?? null, transitivity: item.transitivity ?? null, verb_type: item.verb_type ?? null, adjective_type: item.adjective_type ?? null, suru_meaning: item.suru_meaning ?? null, creator_id: userId }))
            .filter((item: any) => { if (seen.has(item.japanese)) return false; seen.add(item.japanese); return true; });
          const { data: newCards, error: mErr } = await supabase.from("master_cards").upsert(deduped, { onConflict: "japanese" }).select("*");
          if (mErr) throw mErr;
          if (newCards?.length) { await performLinking(newCards.map((c: any) => c.id)); allProcessed = [...allProcessed, ...newCards]; }
          wordsForAI.forEach(w => succeededWords.add(w));
        } catch (aiErr) {
          console.error("AI step failed:", aiErr);
          if (aiErr instanceof Error && aiErr.message === "LIMIT_REACHED") {
            showAlert("Daily word-generation limit reached — this keeps the app free for everyone. Words already in the library were still added; the rest are saved in your list, just try adding them again tomorrow.");
          }
        }
      }
    } catch (err) {
      console.error("Batch add failed:", err);
    } finally {
      flushWordList(words.filter(w => !succeededWords.has(w)));
      setShowList(false);
      if (allProcessed.length > 0) {
        setAddedSummary(Array.from(new Map(allProcessed.map(c => [c.japanese, c])).values()));
        setShowSummary(true);
      }
      setBatchAdding(false);
    }
  };

  const load = async () => {
    setStarting(true);
    setPhase("loading");
    setError(null);
    closeLookup();
    incrementGrammarDailyCount();
    try {
      const [{ data: profileData }, { data: allPatterns }, { data: allScores }] = await Promise.all([
        supabase.from("profiles").select("grammar_score").eq("id", userId).single(),
        supabase.from("grammar_patterns").select("id, pattern, meaning, jlpt_level, example_jp"),
        supabase.from("user_grammar_scores").select("pattern_id, pass, fail, total, percent").eq("user_id", userId),
      ]);

      if (profileData?.grammar_score != null) {
        grammarScoreRef.current = profileData.grammar_score;
      }

      const scoreMap = new Map((allScores ?? []).map(s => [s.pattern_id, s as PatternScoreRow]));
      const byLevel = new Map<JlptLevel, GrammarPattern[]>();
      (allPatterns ?? []).forEach((p) => {
        const level = p.jlpt_level as JlptLevel;
        if (!byLevel.has(level)) byLevel.set(level, []);
        byLevel.get(level)!.push(p as GrammarPattern);
      });

      // Same walk as the intro-screen snapshot: find the current unlocked level.
      let unlockedLevel: JlptLevel = "N5";
      for (const level of JLPT_ORDER) {
        const atLevel = byLevel.get(level) ?? [];
        if (atLevel.length === 0) continue;
        unlockedLevel = level;
        if (!atLevel.every((p) => isMastered(scoreMap.get(p.id)))) break;
      }
      setCurrentLevel(unlockedLevel);

      // Cumulative pool: every pattern from N5 through the unlocked level — unlocking N3
      // doesn't stop N4/N5 weak points from resurfacing.
      const unlockedIdx = JLPT_ORDER.indexOf(unlockedLevel);
      const cumulativePool = JLPT_ORDER.slice(0, unlockedIdx + 1).flatMap((level) => byLevel.get(level) ?? []);

      if (cumulativePool.length === 0) {
        setError("No grammar patterns available yet. Please try again later.");
        setPhase("intro");
        setStarting(false);
        return;
      }

      // Weakest-first: patterns under the minimum-attempt threshold need reps most and
      // sort ahead of everything else; among attempted patterns, lowest accuracy first.
      const weighted = cumulativePool
        .map((p) => {
          const s = scoreMap.get(p.id);
          const weight = !s || s.total < MASTERY_MIN_ATTEMPTS ? -1 : s.percent;
          return { pattern: p, weight };
        })
        .sort((a, b) => a.weight - b.weight);

      // Send 5 extra patterns so the API has room to drop invalid ones — we cap
      // the final question list at PATTERNS_PER_ROUND to keep the quiz at exactly 20.
      const pool = weighted.slice(0, PATTERNS_PER_ROUND + 5).map(({ pattern }) => ({
        id: pattern.id, pattern: pattern.pattern, meaning: pattern.meaning, example_jp: pattern.example_jp,
        jlpt_level: pattern.jlpt_level,
      }));

      const res = await authedFetch("/api/quiz/grammar-patterns", {
        method: "POST",
        body: JSON.stringify({ patterns: pool }),
      });
      refreshUsage();
      const data = await res.json();
      if (Array.isArray(data.questions) && data.questions.length > 0) {
        routineRound.current=startRoutineRound(userId);
        setQuestions(data.questions.slice(0, PATTERNS_PER_ROUND));
        setIndex(0);
        setSelected(null);
        setScore(0);
        setWrong([]);
        setWritingInput("");
        setWritingSubmitted(false);
        setPhase("quiz");
      } else {
        setError(data.error || "Failed to generate quiz. Please try again.");
        setPhase("intro");
      }
    } catch {
      setError("Something went wrong. Please try again.");
      setPhase("intro");
    }
    setStarting(false);
  };

  const finishQuiz = async (finalScore: number, totalQ: number, finalWrong: typeof wrong) => {
    setPhase("done");
    const levelAtStart = jlptLevel(grammarScoreRef.current);
    if (finalWrong.length > 0) {
      supabase.from("grammar_corrections").insert(
        finalWrong.map(w => ({ user_id: userId, mistake: w.mistake, correct: w.correct, reason: w.reason }))
      );
    }
    // Wait for all in-flight recordPatternResult upserts to land before querying updated scores.
    await Promise.all([...pendingWritesRef.current]);
    // Recompute grammar_score from actual pattern mastery — no rolling average.
    // Fetch fresh scores so this session's recordPatternResult writes are included.
    const [{ data: allPatterns }, { data: allScores }] = await Promise.all([
      supabase.from("grammar_patterns").select("id, jlpt_level"),
      supabase.from("user_grammar_scores").select("pattern_id, total, percent").eq("user_id", userId),
    ]);
    const scoreMap = new Map((allScores ?? []).map(s => [s.pattern_id, { total: s.total, percent: s.percent }]));
    const newGrammarScore = grammarPatternScore(allPatterns ?? [], scoreMap);
    const oldGrammarScore = grammarScoreRef.current;
    grammarScoreRef.current = newGrammarScore;
    setSkillScore({ from: oldGrammarScore, to: newGrammarScore });
    const JLPT = ["N5", "N4", "N3", "N2", "N1"];
    const oldLevel = jlptLevel(oldGrammarScore);
    const newLevel = jlptLevel(newGrammarScore);
    if (JLPT.indexOf(newLevel) > JLPT.indexOf(oldLevel)) setLevelUp({ from: oldLevel, to: newLevel });
    supabase.from("profiles").update({ grammar_score: newGrammarScore }).eq("id", userId)
      .then(({ error }) => { if (error) console.error("[grammar_score save]", error.code, error.message); });
    supabase.rpc("log_quiz_daily", { p_type: "grammar", p_n_level: levelAtStart, p_correct: finalScore, p_total: totalQ })
      .then(({ error }) => {
        if (error) console.error("[log_quiz_daily grammar]", error.code, error.message);
        else notifyFriendsQuizDone("grammar");
      });
    supabase.rpc("upsert_score_snapshot", { p_grammar: newGrammarScore });
    try { localStorage.setItem("flashkado-done-grammar", new Date().toLocaleDateString("en-CA")); } catch {}
  };

  const pct = phase === "done" && questions.length > 0 ? score / questions.length : 0;

  return (
    <div className="fixed inset-0 z-[300] bg-slate-50 flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 bg-white shrink-0">
        <div className="flex items-center gap-3">
          <button onClick={() => phase === "intro" || phase === "done" ? onClose() : setBackConfirm(true)} className="flex items-center gap-0.5 text-slate-400 hover:text-slate-700 active:scale-90 transition-all">
            <ChevronLeft size={14} />
            <span className="text-[9px] font-black uppercase tracking-widest">Back</span>
          </button>
          <div className="flex items-center gap-2.5">
            <span className="text-base">📝</span>
            <span className="font-black text-[11px] uppercase tracking-widest text-slate-700">Grammar Quiz</span>
            {phase === "quiz" && questions.length > 0 && (
              <span className="text-[9px] font-black uppercase tracking-widest text-slate-300 ml-1">
                {index + 1} / {questions.length}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={() => setShowList(true)} className="relative p-2 rounded-full hover:bg-slate-100 transition-colors active:scale-90">
            <List size={16} className="text-slate-500" />
            {wordList.length > 0 && (
              <span className="absolute -top-0.5 -right-0.5 bg-indigo-600 text-white text-[9px] font-black rounded-full w-4 h-4 flex items-center justify-center">{wordList.length}</span>
            )}
          </button>
        </div>
      </div>

      {/* Intro */}
      {phase === "intro" && (
        <div className="flex-1 flex flex-col items-center justify-center px-6 py-8 max-w-lg mx-auto w-full text-center gap-5">
          <span className="text-5xl">📝</span>
          <div>
            <h2 className="text-xl font-black text-slate-900 mb-2">
              {currentLevel} Grammar
              {levelProgress.total > 0 && (
                <span className="text-slate-300 font-bold text-base"> · {levelProgress.mastered}/{levelProgress.total} mastered</span>
              )}
            </h2>
            <p className="text-slate-500 font-medium text-sm leading-relaxed">
              Fill-in-the-blank, reading, and writing questions — each one anchored to a real {currentLevel} grammar pattern. Patterns from earlier levels keep resurfacing so nothing goes cold.
            </p>
          </div>
          <div className="w-full bg-emerald-50 border border-emerald-100 rounded-2xl px-4 py-3 text-left space-y-1.5">
            <p className="text-emerald-800 font-bold text-xs leading-relaxed">
              🔓 Answer each <span className="font-black">{currentLevel}</span> pattern correctly and consistently to unlock the next level.
            </p>
            <p className="text-emerald-700 font-medium text-xs leading-relaxed">
              Unseen and weak patterns are always prioritised. Tap any kanji to look it up.
            </p>
          </div>
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">
            20 questions · ~10 min
          </p>
          {usage != null && usage.remaining <= 0 && (
            <p className="text-rose-400 font-black uppercase tracking-widest text-[10px]">
              Daily limit reached — come back tomorrow!
            </p>
          )}
          {error && <p className="text-red-500 font-bold text-xs">{error}</p>}
          <button onClick={load} disabled={starting || (usage != null && usage.remaining <= 0)}
            className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all shadow-sm disabled:opacity-40 flex items-center justify-center gap-2">
            {starting ? <Loader2 size={14} className="animate-spin" /> : null}
            {starting ? "Please wait…" : "Start Quiz"}
          </button>
        </div>
      )}

      {/* Loading */}
      {phase === "loading" && (
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <div className="w-9 h-9 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-slate-400 font-black text-[10px] uppercase tracking-widest">Generating quiz…</p>
          <p className="text-slate-300 font-bold text-[10px]">Please wait, this can take a few seconds</p>
        </div>
      )}

      {/* Done */}
      {phase === "done" && (
        <div className="flex-1 flex flex-col items-center justify-center px-6 py-8 max-w-lg mx-auto w-full">
          <div className="text-center mb-8">
            <div className="text-6xl mb-4">{pct >= 0.8 ? "🏆" : pct >= 0.5 ? "💪" : "📚"}</div>
            <h2 className="text-4xl font-black text-slate-900 mb-1">
              {score}<span className="text-slate-300 font-bold text-2xl"> / {questions.length}</span>
            </h2>
            <p className="text-slate-400 font-black uppercase tracking-widest text-[10px] mt-1">
              {animatedPct}% correct · {pct >= 0.8 ? "Excellent!" : pct >= 0.5 ? "Good work!" : "Keep practicing!"}
            </p>
            {skillScore !== null && (
              <p className="text-amber-600 font-black text-2xl mt-3 tabular-nums">
                Grammar Score <span className="text-4xl">{animatedScore}</span>%
              </p>
            )}
          </div>
          <div className="flex gap-3 w-full">
            <button onClick={onClose}
              className="flex-1 py-4 bg-slate-100 text-slate-600 rounded-2xl font-black uppercase tracking-widest text-[10px] active:scale-95 transition-all">
              Done
            </button>
            <button onClick={load}
              className="flex-1 py-4 bg-emerald-500 text-white rounded-2xl font-black uppercase tracking-widest text-[10px] active:scale-95 transition-all shadow-sm">
              Try Again
            </button>
          </div>
        </div>
      )}

      {/* Quiz */}
      {phase === "quiz" && questions.length > 0 && (() => {
        const q = questions[index];
        const isLast = index + 1 >= questions.length;

        const advance = (wrongItem?: { mistake: string; correct: string; reason: string }, bonusScore = 0) => {
          const nextWrong = wrongItem ? [...wrong, wrongItem] : wrong;
          if (wrongItem) setWrong(nextWrong);
          const effectiveScore = score + bonusScore;
          if (bonusScore > 0) setScore(effectiveScore);
          closeLookup();
          if (isLast) {
            finishQuiz(effectiveScore, questions.length, nextWrong);
          } else {
            setIndex(i => i + 1);
            setSelected(null);
            setWritingInput("");
            setWritingSubmitted(false);
          }
        };

        const advanceBtn = (wrongItem?: Parameters<typeof advance>[0]) => (
          <button onClick={() => advance(wrongItem)}
            className="w-full py-4 bg-slate-800 text-white font-black text-[11px] uppercase tracking-widest rounded-2xl active:scale-95 transition-all">
            {isLast ? "See Results" : "Next →"}
          </button>
        );

        return (
          <div className="flex-1 flex flex-col px-5 py-5 max-w-lg mx-auto w-full min-h-0 overflow-y-auto">
            {/* Progress bar */}
            <div className="mb-5 shrink-0">
              <div className="flex justify-between items-center mb-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">{index + 1} / {questions.length}</span>
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500">{score} correct</span>
              </div>
              <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                <div className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                  style={{ width: `${(index / questions.length) * 100}%` }} />
              </div>
            </div>

            {/* Grammar: fill-in-the-blank */}
            {q.type === "grammar" && (() => {
              const answered = selected !== null;
              const isCorrect = selected === q.answer;
              return (
                <div className="flex flex-col gap-4">
                  <div className="bg-white rounded-3xl border border-slate-100 shadow-sm px-6 py-5">
                    <p className="text-[9px] font-black uppercase tracking-widest text-indigo-400 mb-3">Fill in the blank</p>
                    {q.blank_hint && (
                      <p className="text-[11px] text-slate-400 font-bold mb-2">
                        <TappableText text={q.blank_hint} keyPrefix="hint" onWordTap={handleWordClick} />
                      </p>
                    )}
                    <p className="text-xl leading-relaxed text-slate-800 font-medium">
                      <TappableText text={q.sentence} keyPrefix="sent" onWordTap={handleWordClick} />
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {q.choices.map((choice) => {
                      let style = "bg-white border-slate-200 text-slate-700 hover:bg-slate-50";
                      if (answered) {
                        if (choice === q.answer) style = "bg-emerald-50 border-emerald-400 text-emerald-700";
                        else if (choice === selected) style = "bg-red-50 border-red-400 text-red-700";
                        else style = "bg-white border-slate-200 text-slate-400";
                      }
                      return (
                        <button key={choice}
                          onClick={() => { if (!answered) { setSelected(choice); const ok = choice === q.answer; if (ok) setScore(s => s + 1); recordPatternResult(q.pattern_id, ok); completeRoutineRound(routineRound.current,userId,index,"grammar_quiz"); } }}
                          className={`px-4 py-4 rounded-2xl border-2 text-sm font-black transition-all ${style}`}>
                          <TappableText text={choice} keyPrefix={`ch-${choice}`} onWordTap={handleWordClick} />
                        </button>
                      );
                    })}
                  </div>
                  {answered && (
                    <div className={`rounded-2xl p-4 text-sm ${isCorrect ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>
                      <p className="font-black mb-1">
                        {isCorrect ? "✓ Correct!" : <span>✗ Answer: <TappableText text={q.answer} keyPrefix="ans" onWordTap={handleWordClick} /></span>}
                      </p>
                      <p className="text-xs leading-relaxed">
                        <TappableText text={q.explanation} keyPrefix="exp" onWordTap={handleWordClick} />
                      </p>
                    </div>
                  )}
                  {answered && advanceBtn(isCorrect ? undefined : { mistake: selected!, correct: q.answer, reason: q.sentence })}
                </div>
              );
            })()}

            {/* Reading: JP → EN */}
            {q.type === "reading" && (() => {
              const answered = selected !== null;
              const isCorrect = selected === q.answer;
              return (
                <div className="flex flex-col gap-4">
                  <div className="bg-white rounded-3xl border border-slate-100 shadow-sm px-6 py-5">
                    <p className="text-[9px] font-black uppercase tracking-widest text-violet-400 mb-3">Translate to English</p>
                    <p className="text-xl leading-relaxed text-slate-800 font-medium">
                      <TappableText text={q.japanese} keyPrefix="jp" onWordTap={handleWordClick} />
                    </p>
                  </div>
                  <div className="flex flex-col gap-2">
                    {q.choices.map((choice) => {
                      let style = "bg-white border-slate-200 text-slate-700 hover:bg-slate-50 text-left";
                      if (answered) {
                        if (choice === q.answer) style = "bg-emerald-50 border-emerald-400 text-emerald-700 text-left";
                        else if (choice === selected) style = "bg-red-50 border-red-400 text-red-700 text-left";
                        else style = "bg-white border-slate-200 text-slate-400 text-left";
                      }
                      return (
                        <button key={choice} disabled={answered}
                          onClick={() => { setSelected(choice); const ok = choice === q.answer; if (ok) setScore(s => s + 1); recordPatternResult(q.pattern_id, ok); completeRoutineRound(routineRound.current,userId,index,"grammar_quiz"); }}
                          className={`px-4 py-4 rounded-2xl border-2 text-sm font-bold transition-all ${style}`}>
                          {choice}
                        </button>
                      );
                    })}
                  </div>
                  {answered && (
                    <div className={`rounded-2xl p-4 text-sm ${isCorrect ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>
                      <p className="font-black mb-1">{isCorrect ? "✓ Correct!" : `✗ Answer: ${q.answer}`}</p>
                      <p className="text-xs leading-relaxed">
                        <TappableText text={q.explanation} keyPrefix="rexp" onWordTap={handleWordClick} />
                      </p>
                    </div>
                  )}
                  {answered && advanceBtn(isCorrect ? undefined : { mistake: selected!, correct: q.answer, reason: q.japanese })}
                </div>
              );
            })()}

            {/* Writing: EN → JP */}
            {q.type === "writing" && (
              <div className="flex flex-col gap-4">
                <div className="bg-white rounded-3xl border border-slate-100 shadow-sm px-6 py-5">
                  <p className="text-[9px] font-black uppercase tracking-widest text-amber-500 mb-3">Write in Japanese</p>
                  <p className="text-xl leading-relaxed text-slate-800 font-medium">{q.english}</p>
                  {q.hint && (
                    <p className="text-[11px] text-amber-600 font-bold mt-3">
                      💡 <TappableText text={q.hint} keyPrefix="whint" onWordTap={handleWordClick} />
                    </p>
                  )}
                </div>
                {!writingSubmitted ? (
                  <>
                    <textarea value={writingInput} onChange={e => setWritingInput(e.target.value)}
                      placeholder="日本語で書いてください..." rows={3}
                      className="w-full rounded-2xl border-2 border-slate-200 px-4 py-3 text-base font-bold text-slate-800 outline-none focus:border-amber-400 resize-none bg-white" />
                    <button disabled={!writingInput.trim()} onClick={() => {
                      const isExact = writingInput.trim() === stripFurigana(q.answer).trim();
                      if (isExact) { recordPatternResult(q.pattern_id, true); completeRoutineRound(routineRound.current,userId,index,"grammar_quiz"); }
                      setWritingSubmitted(true);
                    }}
                      className="w-full py-4 bg-amber-500 text-white font-black text-[11px] uppercase tracking-widest rounded-2xl active:scale-95 transition-all disabled:opacity-40">
                      Check Answer
                    </button>
                  </>
                ) : (() => {
                  const isExact = writingInput.trim() === stripFurigana(q.answer).trim();
                  return (
                    <>
                      <div className={`bg-white rounded-3xl border shadow-sm px-6 py-5 ${isExact ? "border-emerald-200" : "border-slate-100"}`}>
                        {isExact && <p className="text-[9px] font-black uppercase tracking-widest text-emerald-500 mb-2">✓ Exact match</p>}
                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-3">Model answer</p>
                        <p className="text-base font-bold text-slate-800">
                          <TappableText text={q.answer} keyPrefix="wans" onWordTap={handleWordClick} />
                        </p>
                        <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                          <TappableText text={q.explanation} keyPrefix="wexp" onWordTap={handleWordClick} />
                        </p>
                      </div>
                      {isExact ? (
                        <button onClick={() => advance(undefined, 1)}
                          className="w-full py-4 bg-emerald-500 text-white rounded-2xl font-black border-b-4 border-emerald-600 active:border-b-0 active:translate-y-1 transition-all uppercase text-[11px] tracking-widest">
                          Continue
                        </button>
                      ) : (
                        <>
                          <p className="text-[10px] text-slate-400 font-black uppercase tracking-widest text-center">Did you get it right?</p>
                          <div className="flex gap-3">
                            <button onClick={() => { recordPatternResult(q.pattern_id, true); completeRoutineRound(routineRound.current,userId,index,"grammar_quiz"); advance(undefined, 1); }}
                              className="flex-1 py-4 bg-emerald-50 text-emerald-600 rounded-2xl font-black border-b-4 border-emerald-200 active:border-b-0 active:translate-y-1 transition-all uppercase text-[10px] tracking-widest">
                              ✓ Got it
                            </button>
                            <button onClick={() => { recordPatternResult(q.pattern_id, false); completeRoutineRound(routineRound.current,userId,index,"grammar_quiz"); advance({ mistake: writingInput, correct: q.answer, reason: q.english }); }}
                              className="flex-1 py-4 bg-rose-50 text-rose-600 rounded-2xl font-black border-b-4 border-rose-200 active:border-b-0 active:translate-y-1 transition-all uppercase text-[10px] tracking-widest">
                              ✗ Missed
                            </button>
                          </div>
                        </>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Leave confirmation ── */}
      {backConfirm && (
        <>
          <div className="fixed inset-0 z-40 bg-black/20" onClick={() => setBackConfirm(false)} />
          <div className="fixed bottom-0 left-0 right-0 z-50 bg-white rounded-t-3xl shadow-2xl border-t border-slate-100 p-5"
            style={{ paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))" }}
            onClick={(e) => e.stopPropagation()}>
            <p className="text-base font-black text-slate-800 mb-1">Leave the quiz?</p>
            <p className="text-xs text-slate-500 leading-relaxed mb-4">This counts as one of today&apos;s quiz slots. You&apos;ll need to generate a new quiz when you return.</p>
            <div className="flex gap-3">
              <button onClick={() => setBackConfirm(false)}
                className="flex-1 py-3.5 bg-slate-100 text-slate-600 rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all">
                Cancel
              </button>
              <button onClick={onClose}
                className="flex-1 py-3.5 bg-indigo-600 text-white rounded-2xl font-black uppercase tracking-widest text-[11px] active:scale-95 transition-all shadow-sm">
                Leave
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── Word lookup (shared with the Reader / Sensei chat) — adds to the word list ── */}
      {lookup && (
        <WordLookupSheet
          lookup={lookup}
          onClose={closeLookup}
          onEditWord={setEditWord}
          onAdd={(w) => { if (!wordList.includes(w)) syncWordList([...wordList, w]); }}
          isAdded={(w) => wordList.includes(w)}
          addLabel="Add to List"
          addIcon={<List size={11} />}
        />
      )}

      {/* ── Word list panel ── */}
      {showList && (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center px-4 pt-4 pb-28 sm:p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white w-full max-w-lg rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden max-h-[80vh]">
            <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
              <div>
                <h2 className="text-base font-black text-slate-800 uppercase italic tracking-tighter">To Add</h2>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">{wordList.length} word{wordList.length !== 1 ? "s" : ""} · one per line</p>
              </div>
              <button onClick={() => { flushWordList(); setShowList(false); }} className="h-8 w-8 flex items-center justify-center rounded-full hover:bg-slate-100 text-slate-400"><X size={14} /></button>
            </div>
            <div className="p-4 flex-1 overflow-y-auto">
              <textarea
                defaultValue={wordList.join("\n")}
                onChange={(e) => syncWordList(e.target.value.split("\n").map(w => w.trim()).filter(Boolean))}
                placeholder="Tap kanji in the quiz to add words here…"
                className="w-full min-h-[160px] rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all resize-none"
              />
            </div>
            <div className="p-4 border-t border-slate-100 flex gap-3">
              <button onClick={() => syncWordList([])} disabled={wordList.length === 0}
                className="px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest text-slate-500 bg-slate-100 hover:bg-slate-200 transition-all disabled:opacity-40">
                Clear
              </button>
              <button onClick={() => addListToDeck(wordList.join("\n"))} disabled={batchAdding || wordList.length === 0}
                className="flex-1 flex items-center justify-center gap-1.5 py-3 rounded-2xl text-xs font-black uppercase tracking-widest bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-40">
                {batchAdding ? <Loader2 size={13} className="animate-spin" /> : null}
                {batchAdding ? "Adding…" : "Add All to Deck"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Summary modal ── */}
      {showSummary && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white w-full max-w-lg rounded-3xl shadow-2xl border border-slate-200 flex flex-col max-h-[80vh] overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex justify-between items-center">
              <div>
                <h2 className="text-base font-black text-slate-800">Added to Deck</h2>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">{addedSummary.length} card{addedSummary.length !== 1 ? "s" : ""}</p>
              </div>
              <button onClick={() => setShowSummary(false)} className="h-8 w-8 flex items-center justify-center rounded-full hover:bg-slate-100 text-slate-400"><X size={14} /></button>
            </div>
            <div className="p-4 flex-1 overflow-y-auto space-y-2">
              {addedSummary.map((c, i) => (
                <div key={i} className="flex items-center gap-3 py-1">
                  <span className="text-sm font-black text-slate-800">{c.japanese}</span>
                  <span className="text-xs text-indigo-500 font-bold">{c.reading}</span>
                  <span className="text-xs text-slate-500 flex-1 truncate">{c.english}</span>
                </div>
              ))}
            </div>
            <div className="p-4 border-t border-slate-100">
              <button onClick={() => setShowSummary(false)}
                className="w-full py-3 rounded-2xl text-xs font-black uppercase tracking-widest bg-indigo-600 text-white active:scale-95 transition-all">
                Done
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ── Level-up celebration ── */}
      {levelUp && (
        <LevelUpModal from={levelUp.from} to={levelUp.to} quizType="grammar" onDismiss={() => setLevelUp(null)} />
      )}
    </div>
  );
}
