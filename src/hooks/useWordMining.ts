"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { authedFetch } from "@/lib/authedFetch";
import { useAddWords, type AddedWordSummary } from "@/hooks/useAddWords";
import type { WordStatus } from "@/components/TappableText";
import { kanjiRe, splitTappableText } from "@/lib/japaneseText";
import { deckStatusFromScores, type ScoresJson } from "@/hooks/useWordLookup";
import type { ExtractedWord } from "@/lib/japaneseTokenizer";

// "Kanji words only" filter for the "Not in your deck" list — hides words with no kanji
// at all (ちょっと, ラーメン); kanji words keep their okurigana (食べる). A per-viewer
// preference, so browser storage is fine (every access guarded — it can be unavailable).
const KANJI_ONLY_KEY = "flashkado-newwords-kanji-only";
function loadKanjiOnly(): boolean {
  try { return localStorage.getItem(KANJI_ONLY_KEY) === "1"; } catch { return false; }
}

/**
 * Everything a "read real Japanese and mine words from it" screen needs (the Reader,
 * the Watch view):
 * - deck status per tapped word, for the violet (new) / rose (weak) / emerald (easy) highlights
 * - the "Not in your deck" list — the server tokenizes the text into dictionary forms
 *   (食べた → 食べる, no AI) and drops what's already in the deck; AI only runs when the
 *   user batch-adds the ones they picked
 * - adding words straight into the deck (useAddWords)
 */
export function useWordMining(userId: string) {
  const [deckId, setDeckId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [blocklist, setBlocklist] = useState<string[]>([]);

  // loadWordStatus awaits this instead of reading `deckId` directly — a word
  // genuinely in the deck was showing as "not in deck" when it ran before this
  // mount-time fetch resolved (deckId still null reads the same as "no deck").
  // Awaiting the in-flight fetch itself closes that race outright, rather than
  // relying on the caller happening to wait long enough before calling in.
  const deckIdPromiseRef = useRef<Promise<string | null> | null>(null);
  const deckLookupFailedRef=useRef(false);
  const miningAccountRef=useRef(userId);miningAccountRef.current=userId;

  useEffect(() => {
    if (!userId) return;
    let cancelled=false;deckLookupFailedRef.current=false;
    deckIdPromiseRef.current = Promise.all([
      supabase.from("decks").select("id").eq("user_id", userId).eq("is_default", true).maybeSingle(),
      supabase.from("profiles").select("is_admin, blocked_words").eq("id", userId).maybeSingle(),
    ]).then(([deckRes, profileRes]) => {
      const id = deckRes.data?.id ?? null;
      if(cancelled||miningAccountRef.current!==userId)return null;
      deckLookupFailedRef.current=!!deckRes.error;
      setDeckId(id);
      setIsAdmin(!!profileRes.data?.is_admin);
      setBlocklist(profileRes.data?.blocked_words ?? []);
      return id;
    }).catch(()=>{if(!cancelled)deckLookupFailedRef.current=true;return null;});
    return()=>{cancelled=true;};
  }, [userId]);

  const {
    loading: addLoading,
    processWords,
    addedWordsSummary,
    showSummary,
    setShowSummary,
    deleteFromSummary,
    limitApplied,
  } = useAddWords({
    userId,
    deckId: deckId ?? "",
    isAdmin,
    blocklist,
  });
  const [addedWords, setAddedWords] = useState<Set<string>>(new Set());

  // ── Deck status for highlighting ──
  const [wordStatus, setWordStatus] = useState<Map<string, { status: WordStatus; accuracy?: number }>>(new Map());
  const getWordStatus = (word: string): WordStatus => wordStatus.get(word)?.status ?? "new";
  const getVerifiedWordStatus=(word:string):WordStatus|undefined=>wordStatus.get(word)?.status;

  const markKnown = (words: Iterable<string>) => {
    const list = [...words];
    setAddedWords((prev) => new Set([...prev, ...list]));
    setWordStatus((prev) => {
      const next = new Map(prev);
      list.forEach((w) => next.set(w, { status: "known" }));
      return next;
    });
  };

  // Look up every kanji word in the text against the user's own deck (not just
  // master_cards — a word can exist there without this user ever having added it),
  // so new/weak words can be highlighted instead of treated the same as known ones.
  const loadWordStatus = async (text: string,opts?:{strict?:boolean;isCurrent?:()=>boolean}) => {
    const guard=()=>{if(opts?.strict&&(miningAccountRef.current!==userId||opts.isCurrent&&!opts.isCurrent()))throw new DOMException("Passage or account changed","AbortError");};
    guard();
    // Same word units TappableText renders, so every highlighted word has a status.
    const words = [...new Set(splitTappableText(text).filter((p) => p.word).map((p) => p.text))];
    if (words.length === 0) { guard();setWordStatus(new Map()); return; }

    // Dictionary form of each unit (難しかった → 難しい) from the server tokenizer — no AI.
    // If it fails, words are matched exactly as written.
    let forms: Record<string, string> = {};
    try {
      const res = await authedFetch("/api/reader/forms", { method: "POST", body: JSON.stringify({ words }) });
      if (res.ok) forms = (await res.json()).forms ?? {};
      else if(opts?.strict)throw Error("Dictionary forms unavailable");
    } catch(error) { if(opts?.strict)throw error; /* exact matching only */ }
    guard();

    // Status per card text, for both the written form and the dictionary form.
    const statusByJapanese = new Map<string, { status: WordStatus; accuracy?: number }>();
    const candidates = [...new Set(words.flatMap((w) => [w, forms[w] ?? w]))];
    // Wait for the mount-time deck id fetch if it's still in flight — reading the
    // `deckId` state directly here could still be null on a fast call (e.g.
    // reopening a saved passage right after navigating in), which read exactly
    // like "no deck" below and marked everything as not-in-deck, even words that
    // genuinely are.
    const resolvedDeckId = deckIdPromiseRef.current ? await deckIdPromiseRef.current : deckId;
    guard();if(opts?.strict&&deckLookupFailedRef.current)throw Error("Deck status unavailable");
    // Chunked so long texts (full video transcripts) don't blow past PostgREST's URL limit.
    for (let i = 0; i < candidates.length; i += 100) {
      const chunk = candidates.slice(i, i + 100);
      const { data: cards,error:cardsError } = await supabase.from("master_cards").select("id, japanese").in("japanese", chunk);
      guard();if(opts?.strict&&cardsError)throw cardsError;
      const cardIds = (cards ?? []).map((c) => c.id);
      const { data: scores,error:scoresError } = cardIds.length
        ? await supabase.from("user_scores").select("card_id, scores_json").eq("user_id", userId).in("card_id", cardIds)
        : { data: [] as { card_id: string; scores_json: ScoresJson }[],error:null };
      guard();if(opts?.strict&&scoresError)throw scoresError;
      const scoreByCardId = new Map((scores ?? []).map((s) => [s.card_id, s.scores_json as ScoresJson]));

      // A user_scores row existing isn't proof the word is in the deck — a card whose
      // deck_cards link was ever removed without its score row left it permanently
      // highlighted as "known" here even after it left the deck. Same bug class
      // useWordLookup's checkDeck fixes; deck membership is the actual source of truth.
      const { data: links,error:linksError } = resolvedDeckId && cardIds.length
        ? await supabase.from("deck_cards").select("card_id").eq("deck_id", resolvedDeckId).in("card_id", cardIds)
        : { data: [] as { card_id: string }[],error:null };
      guard();if(opts?.strict&&linksError)throw linksError;
      const linkedIds = new Set((links ?? []).map((l) => l.card_id));

      for (const card of cards ?? []) {
        const s = scoreByCardId.get(card.id);
        if (!linkedIds.has(card.id)) continue;
        if(!s){if(opts?.strict)statusByJapanese.set(card.japanese,{status:"known"});continue;} // in the shared library but not in this user's deck
        statusByJapanese.set(card.japanese, deckStatusFromScores(s));
      }
    }

    const map = new Map<string, { status: WordStatus; accuracy?: number }>();
    for (const word of words) {
      const form = forms[word];
      map.set(word, statusByJapanese.get(word) ?? (form ? statusByJapanese.get(form) : undefined) ?? { status: "new" });
    }
    guard();setWordStatus(map);
  };

  // ── "Not in your deck" list ──
  // `newWords` is the server-tokenized auto-extract from the current clip/passage —
  // loadNewWords() replaces it wholesale every time the text changes. `manualWords` is
  // words queued one at a time from the lookup sheet; kept separate so a clip-range
  // edit (which re-tokenizes and overwrites `newWords`) can never silently drop one.
  const [newWords, setNewWords] = useState<ExtractedWord[]>([]);
  const [manualWords, setManualWords] = useState<ExtractedWord[]>([]);
  const [selectedNew, setSelectedNew] = useState<Set<string>>(new Set());
  const [newWordsError, setNewWordsError] = useState(false);
  const [newWordsLoading, setNewWordsLoading] = useState(false);

  const allNewWords = useMemo(() => {
    const seen = new Set(newWords.map((w) => w.word));
    return [...newWords, ...manualWords.filter((w) => !seen.has(w.word))];
  }, [newWords, manualWords]);

  // JLPT level per "not in your deck" word, from Jisho (same source WordLookupSheet's
  // own badge uses) — the server tokenizer that builds this list (kuromoji) has no
  // JLPT data of its own. One lookup per word the first time it shows up here, cached
  // in a ref so it's never re-fetched (words in/out of kanjiOnly don't need a re-ask).
  const [jlptByWord, setJlptByWord] = useState<Record<string, string[]>>({});
  const jlptRequestedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const w of allNewWords) {
      if (jlptRequestedRef.current.has(w.word)) continue;
      jlptRequestedRef.current.add(w.word);
      fetch(`/api/jisho?word=${encodeURIComponent(w.word)}`)
        .then((r) => r.json())
        .then((d) => setJlptByWord((prev) => ({ ...prev, [w.word]: d.found ? (d.jlpt ?? []) : [] })))
        .catch(() => setJlptByWord((prev) => ({ ...prev, [w.word]: [] })));
    }
  }, [allNewWords]);

  const [kanjiOnly, setKanjiOnly] = useState(false);
  useEffect(() => { setKanjiOnly(loadKanjiOnly()); }, []);
  const toggleKanjiOnly = () =>
    setKanjiOnly((prev) => {
      try { localStorage.setItem(KANJI_ONLY_KEY, prev ? "0" : "1"); } catch { /* ignore */ }
      return !prev;
    });

  // What the list shows (and what "Select all" / "Add" act on) after the filter.
  const visibleNewWords = kanjiOnly ? allNewWords.filter((w) => kanjiRe.test(w.word)) : allNewWords;
  const visibleSelectedCount = visibleNewWords.filter((w) => selectedNew.has(w.word)).length;

  const lastTextRef = useRef("");

  const loadNewWords = async (text: string) => {
    lastTextRef.current = text;
    setNewWordsError(false);
    setNewWordsLoading(true);
    try {
      const res = await authedFetch("/api/reader/words", { method: "POST", body: JSON.stringify({ text }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      // Already filtered against the deck server-side (across forms: 食べた/食べる, おいしい/美味しい).
      const missing = ((data.words as ExtractedWord[]) ?? []).filter((w) => !blocklist.includes(w.word));
      setNewWords(missing);
      setSelectedNew(new Set(missing.map((w) => w.word)));
    } catch {
      setNewWords([]);
      setNewWordsError(true);
    } finally {
      setNewWordsLoading(false);
    }
  };

  const clearNewWords = () => {
    setNewWords([]);
    setManualWords([]);
    setSelectedNew(new Set());
    setNewWordsError(false);
  };

  const toggleNewWord = (word: string) =>
    setSelectedNew((prev) => {
      const next = new Set(prev);
      if (next.has(word)) next.delete(word); else next.add(word);
      return next;
    });

  const toggleAllNewWords = () =>
    setSelectedNew((prev) => {
      const next = new Set(prev);
      const allOn = visibleSelectedCount === visibleNewWords.length;
      visibleNewWords.forEach((w) => (allOn ? next.delete(w.word) : next.add(w.word)));
      return next;
    });

  const addSelectedNewWords = async () => {
    const words = visibleNewWords.filter((w) => selectedNew.has(w.word)).map((w) => w.word);
    if (words.length === 0) return;
    const added = await processWords(words);
    if (added.size === 0) return;
    setNewWords((prev) => prev.filter((w) => !added.has(w.word)));
    setManualWords((prev) => prev.filter((w) => !added.has(w.word)));
    setSelectedNew((prev) => new Set([...prev].filter((w) => !added.has(w))));
    markKnown(added);
  };

  /** Add one word (from the lookup sheet) straight into the deck. */
  const addWord = async (word: string) => {
    await processWords([word]);
    markKnown([word]);
  };

  /** Queue one word (from the lookup sheet) into the "Not in your deck" list instead of
   * adding it straight away — same batch-review-then-add flow as the auto-extracted list.
   * Kept in `manualWords`, not `newWords`, so a later clip/passage re-tokenize (which
   * replaces `newWords` wholesale) can never silently drop it. */
  const queueWord = (word: string, reading = "") => {
    if (allNewWords.some((w) => w.word === word) || addedWords.has(word)) return;
    setManualWords((prev) => [...prev, { word, reading, pos: "" }]);
    setSelectedNew((prev) => new Set(prev).add(word));
  };

  /** Undo from the "Words added" summary: remove from the deck, un-highlight, and put it back in the list. */
  const removeAdded = async (word: AddedWordSummary) => {
    await deleteFromSummary(word.id);
    setAddedWords((prev) => {
      const next = new Set(prev);
      next.delete(word.japanese);
      return next;
    });
    setWordStatus((prev) => new Map(prev).set(word.japanese, { status: "new" }));
    if (lastTextRef.current) loadNewWords(lastTextRef.current);
  };

  return {
    addedWordsSummary,
    showSummary,
    closeSummary: () => setShowSummary(false),
    removeAdded,
    addLoading,
    addedWords,
    addWord,
    queueWord,
    getWordStatus,getVerifiedWordStatus,
    loadWordStatus,
    newWords: allNewWords,
    visibleNewWords,
    visibleSelectedCount,
    jlptByWord,
    kanjiOnly,
    toggleKanjiOnly,
    selectedNew,
    newWordsError,
    newWordsLoading,
    loadNewWords,
    clearNewWords,
    toggleNewWord,
    toggleAllNewWords,
    addSelectedNewWords,
    limitApplied,
  };
}

export type WordMining = ReturnType<typeof useWordMining>;
