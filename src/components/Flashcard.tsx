"use client";
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, useMotionValue, useTransform } from "framer-motion";
import { Star, Lightbulb, Loader2, X, Expand, MessageCircle } from "lucide-react";
import { FlashcardData, KanjiMnemonic } from "@/lib/types";
import { suruLabel } from "@/lib/verbConjugation";
import { supabase } from "@/lib/supabase";
import { translations } from "@/lib/languages";
import { speak } from "@/lib/tts";
import { useAppAlert } from "@/context/AlertContext";
import RealLifeContexts from "@/components/RealLifeContexts";
import { authedFetch } from "@/lib/authedFetch";

// Only kanji carry a radical/origin story worth explaining — hiragana, katakana,
// and punctuation in the word (okurigana, particles) don't.
const KANJI_RE = /[一-鿿]/;

const JLPT_BADGE_COLOR: Record<string, string> = {
  N5: "bg-emerald-100 text-emerald-700 border-emerald-200",
  N4: "bg-sky-100 text-sky-700 border-sky-200",
  N3: "bg-amber-100 text-amber-700 border-amber-200",
  N2: "bg-orange-100 text-orange-700 border-orange-200",
  N1: "bg-rose-100 text-rose-700 border-rose-200",
};

interface FlashcardProps {
  card: FlashcardData;
  language: "en" | "jp";
  userId: string;
  onSwipe?: (direction: "left" | "right") => void;
  autoPlayJp?: boolean;
  autoPlayEn?: boolean;
  sfxEnabled?: boolean;
  isFlipped: boolean;
  onFlip: (state: boolean) => void;
  audioPulse?: number;
  isPriority?: boolean;
  onTogglePriority?: () => void;
  onMnemonicGenerated?: (cardId: string, mnemonic: KanjiMnemonic) => void;
}

const triggerHaptic = (ms = 10) => {
  if (typeof window !== "undefined" && window.navigator.vibrate) {
    window.navigator.vibrate(ms);
  }
};


export default function Flashcard({
  card,
  language,
  userId,
  onSwipe,
  autoPlayJp,
  autoPlayEn,
  sfxEnabled,
  isFlipped, // Use prop instead of local state
  onFlip, // Use prop setter
  audioPulse,
  isPriority,
  onTogglePriority,
  onMnemonicGenerated,
}: FlashcardProps) {
  const t = translations.en;
  const { showAlert, showConfirm } = useAppAlert();
  //const [flipped, setFlipped] = useState(false);
  const [hasVibrated, setHasVibrated] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [showMnemonic, setShowMnemonic] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [practiceKey, setPracticeKey] = useState<string | null>(null);
  const [teExample, setTeExample] = useState<{ jp: string; en: string } | null>(null);
  const [teExampleLoading, setTeExampleLoading] = useState(false);
  const [teExampleError, setTeExampleError] = useState(false);
  useEffect(() => {
    setTeExample(null);
    setTeExampleError(false);
  }, [card.id, card.te_form]);

  useEffect(() => {
    if (!showDetails || !card.te_form) return;
    let cancelled = false;
    setTeExampleLoading(true);
    setTeExampleError(false);
    authedFetch("/api/te-form-example", {
      method: "POST",
      body: JSON.stringify({ cardId: card.id }),
    }).then(async (response) => {
      if (!response.ok) throw new Error("Example unavailable");
      return response.json() as Promise<{ jp: string; en: string }>;
    }).then((example) => {
      if (!cancelled) setTeExample({ jp: example.jp, en: example.en });
    }).catch(() => {
      if (!cancelled) setTeExampleError(true);
    }).finally(() => {
      if (!cancelled) setTeExampleLoading(false);
    });
    return () => { cancelled = true; };
  }, [showDetails, card.id, card.te_form]);

  const [mnemonicLoading, setMnemonicLoading] = useState(false);
  const [mnemonicError, setMnemonicError] = useState<string | null>(null);

  // 1. Setup Motion Values for Swipe
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-200, 200], [-25, 25]);
  const opacity = useTransform(x, [-200, -150, 0, 150, 200], [0, 1, 1, 1, 0]);

  // Pass/Fail Glow transforms
  const passOpacity = useTransform(x, [20, 120], [0, 1]);
  const failOpacity = useTransform(x, [-20, -120], [0, 1]);

  const isAudioUnlocked = useRef(false);

  const playUISound = (type: "success" | "fail", enabled: boolean) => {
    if (!enabled || typeof window === "undefined") return;
    try {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      gain.connect(ctx.destination);

      if (type === "success") {
        // Soft ascending two-tone chime
        [523.25, 783.99].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          osc.type = "sine";
          osc.frequency.value = freq;
          osc.connect(gain);
          osc.start(ctx.currentTime + i * 0.1);
          osc.stop(ctx.currentTime + i * 0.1 + 0.18);
          gain.gain.setValueAtTime(0.18, ctx.currentTime + i * 0.1);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.1 + 0.18);
        });
      } else {
        // Soft single low thud
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(220, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(110, ctx.currentTime + 0.15);
        osc.connect(gain);
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.2);
      }

      setTimeout(() => ctx.close(), 600);
    } catch { /* audio not available */ }
  };

  const forceUnlock = () => {
    isAudioUnlocked.current = true;
  };

  useEffect(() => {
    if (!card) return; // Guard clause: do nothing if card is null
    setIsReady(false);
    setShowDetails(false);
    const timer = setTimeout(() => setIsReady(true), 50);
    return () => clearTimeout(timer);
  }, [card?.id]); // Added optional chaining here

  useEffect(() => {
    if (audioPulse === 0) return; // Don't play on initial mount

    const text = isFlipped
      ? card.japanese // Back text
      : language === "jp"
        ? card.japanese
        : card.english; // Front text

    const lang = isFlipped ? "ja-JP" : language === "jp" ? "ja-JP" : "en-US";

    speak(text, lang);
  }, [audioPulse]);

  // 2. Monitor 'x' for Haptics
  useEffect(() => {
    const unsubscribe = x.on("change", (latestX) => {
      const threshold = 60;
      if (Math.abs(latestX) > threshold && !hasVibrated) {
        triggerHaptic(50);
        setHasVibrated(true);
      } else if (Math.abs(latestX) < threshold && hasVibrated) {
        setHasVibrated(false);
      }
    });
    return () => unsubscribe();
  }, [x, hasVibrated]);

  // 3. Auto-play Audio on Front (When card appears)
  useEffect(() => {
    if (!card) return; // 🛡️ Safety Guard
    onFlip(false);

    // Check if ANY auto-play is enabled first
    const shouldPlayJp = language === "jp" && autoPlayJp;
    const shouldPlayEn = language === "en" && autoPlayEn;

    // If both are off, don't even start the timer
    if (!shouldPlayJp && !shouldPlayEn) return;

    const timer = setTimeout(() => {
      window.speechSynthesis.getVoices();

      if (shouldPlayJp) {
        speak(card.reading || card.japanese, "ja-JP");
      } else if (shouldPlayEn) {
        speak(card.english, "en-US");
      }
    }, 50);

    return () => clearTimeout(timer);
  }, [card?.id, language, autoPlayJp, autoPlayEn]);

  // 4. Auto-play Audio on Flip (When card is turned over)
  useEffect(() => {
    if (!card || !isFlipped) return; // 🛡️ Safety Guard
    if (isFlipped) {
      // 🔥 ALWAYS speak Japanese on the back if autoPlayJp is enabled
      // regardless of whether the front was English or Japanese.
      if (autoPlayJp) {
        speak(card.reading || card.japanese, "ja-JP");
      }
      // Fallback: If they specifically want English auto-play and JP is off
      else if (language === "jp" && autoPlayEn) {
        speak(card.english, "en-US");
      }
    }
  }, [isFlipped, card?.id, autoPlayJp, autoPlayEn]);

  const swipeHaptic = (type: "success" | "fail") => {
    if (typeof window === "undefined" || /iPad|iPhone|iPod/.test(navigator.userAgent)) return;
    if (!navigator.vibrate) return;
    navigator.vibrate(type === "success" ? [80] : [30, 60, 30]);
  };

  const handleDragEnd = (event: any, info: any) => {
    const swipeThreshold = 60;

    forceUnlock();

    if (info.offset.x > swipeThreshold || (info.offset.x > 24 && info.velocity.x > 450)) {
      onSwipe?.("right");
      playUISound("success", sfxEnabled ?? false);
      swipeHaptic("success");
    } else if (info.offset.x < -swipeThreshold || (info.offset.x < -24 && info.velocity.x < -450)) {
      onSwipe?.("left");
      playUISound("fail", sfxEnabled ?? false);
      swipeHaptic("fail");
    }
    setHasVibrated(false);
  };

  // --- THE FIX: UNIFIED AUDIO LOGIC ---
  const handlePlayAudio = (e: React.MouseEvent, isBackSide: boolean) => {
    e.stopPropagation();

    let textToSpeak = "";
    let langToUse: "ja-JP" | "en-US" = "en-US";

    if (!isBackSide) {
      // Front Side Logic
      if (language === "jp") {
        textToSpeak = card.reading || card.japanese;
        langToUse = "ja-JP";
      } else {
        textToSpeak = card.english;
        langToUse = "en-US";
      }
    } else {
      // Back Side Logic
      // if (language === "jp") {
      //   textToSpeak = card.english;
      //   langToUse = "en-US";
      // } else {
      textToSpeak = card.reading || card.japanese;
      langToUse = "ja-JP";
    }

    speak(textToSpeak, langToUse);
  };

  const handleReport = async (e: React.MouseEvent) => {
    e.stopPropagation(); // CRITICAL: Prevents the card from flipping/swiping when clicking report

    const suggestion = window.prompt(t.report_placeholder);

    if (!suggestion) return;

    const { error } = await supabase.from("card_reports").insert({
      card_id: card.id,
      user_id: userId,
      suggested_meaning: suggestion,
    });

    if (error) {
      showAlert(error.message);
    } else {
      showAlert(t.report_sent);
    }
  };

  const handleOpenMnemonic = async (e: React.MouseEvent) => {
    e.stopPropagation();

    // Only confirm when this is about to spend an AI call — viewing an already-cached
    // mnemonic is free, so no need to make the user tap through a dialog for that.
    if (!card.mnemonic && !mnemonicLoading) {
      const confirmed = await showConfirm(
        `Generate a memory aid for ${card.japanese}? This uses one of your daily AI lookups.`,
        { title: "Remember this kanji?", confirmLabel: "Generate" },
      );
      if (!confirmed) return;
    }

    setShowMnemonic(true);
    if (card.mnemonic || mnemonicLoading) return; // show cached result or current progress

    setMnemonicLoading(true);
    setMnemonicError(null);
    try {
      const res = await authedFetch("/api/mnemonic", {
        method: "POST",
        body: JSON.stringify({ japanese: card.japanese, reading: card.reading, english: card.english }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMnemonicError(data.error || "Couldn't generate a mnemonic right now.");
        return;
      }
      const mnemonic: KanjiMnemonic = { entries: data.entries, origin: data.origin };
      // Cache on the shared card row — same mnemonic for every user who studies this word.
      await supabase.from("master_cards").update({ mnemonic }).eq("id", card.id);
      onMnemonicGenerated?.(card.id, mnemonic);
    } catch {
      setMnemonicError("Couldn't generate a mnemonic right now.");
    } finally {
      setMnemonicLoading(false);
    }
  };

  // Kanji's own pinned size on the back (Recall direction) — never shrunk, since
  // both it and its furigana are naturally short and are the actual flashcard
  // content, not filler that should visually recede.
  const BACK_JP_PINNED_SIZE = "text-5xl sm:text-6xl";
  const READING_SIZE = "text-lg";
  // The example sentence/translation are supporting content, not something worth
  // reading at length — always small and fixed, never adjustable, so they never hog
  // the room the meaning/te-form actually need to be legible.
  const SENTENCE_SIZE = "text-xs";
  const TRANSLATION_SIZE = "text-[9px]";
  // Only two sizes, period — big by default, small only once there's genuinely too
  // much text to read comfortably at the big size. No in-between tiers: those kept
  // turning into multi-step state machines (see isHeadingBig/isTeFormBig below) that
  // were hard to reason about and easy to leave subtly wrong.
  const HEADING_BIG = "text-4xl";
  const HEADING_SMALL = "text-2xl";
  const TE_FORM_BIG = "text-sm";
  const TE_FORM_SMALL = "text-xs";

  const getFontSize = (text: string, isJapanese: boolean) => {
    const len = text.length;
    if (isJapanese) {
      if (len > 15) return "text-xl"; // Long sentences
      if (len > 10) return "text-2xl";
      if (len > 8) return "text-3xl";
      if (len > 5) return "text-4xl";
      return "text-5xl sm:text-6xl"; // Single Kanji/Short words
    } else {
      if (len > 50) return "text-lg"; // Very long definitions
      if (len > 35) return "text-xl";
      if (len > 25) return "text-2xl";
      if (len > 15) return "text-3xl";
      return "text-3xl sm:text-4xl";
    }
  };

  // const handlePlayAudio = (
  //   e: React.MouseEvent,
  //   text: string,
  //   lang: "ja-JP" | "en-US",
  // ) => {
  //   e.stopPropagation();
  //   speak(text, lang);
  // };
  // --- SAFETY CHECK FOR TEXT LOGIC ---
  // Fallback to empty strings if card is null to prevent the crash
  const frontText = card
    ? language === "jp"
      ? card.japanese
      : card.english
    : "";
  const backText = card
    ? language === "jp"
      ? card.english
      : card.japanese
    : "";

  // Use optional chaining here too
  const isBackJapanese = card ? backText === card.japanese : false;

  // Shared with the size calc below (isHeadingBig/isTeFormBig) so a te-form that
  // isn't actually rendered (hidden for suru verbs) never affects the meaning's size.
  const showsTeForm = !!(card?.te_form && card?.partOfSpeech === "verb" && !card?.japanese?.endsWith("する"));

  // Per-card accuracy/reflex-speed now lives in the header above the card (StudyView),
  // not here — this card's own vertical space is tight enough already (badges +
  // te-form can run close to the limit on their own) that reserving a line for it here
  // was part of what made the furigana-clipping problem worse, not just a symptom of it.

  // The meaning should read clearly bigger than the (fixed-size) reading above it by
  // default — only a meaning that's long enough to not read comfortably at the big
  // size gives up that size. Just the meaning's own character count, nothing about
  // badges/te-form/suru factored in — those still get their own room below via their
  // own rendering, they don't change how big the meaning itself gets to be.
  //
  // This is a PURE calculation from the current card's own text — deliberately no
  // React state and no measure-after-render effect, and only two possible outcomes
  // (big or small) rather than a multi-tier ladder. An earlier version measured
  // scrollHeight/clientHeight and incrementally stepped a shrink index down (and
  // reset it back up on card change) across three separate pieces of state. After
  // several rounds of tweaks that machinery became too easy to leave in a state
  // nobody could fully reason about by inspection. A plain function of this card's
  // own backText can't get "stuck" carrying over something from whichever card was
  // shown before it.
  const backTextLen = backText.length;
  const teFormLen = showsTeForm ? (card?.te_form?.length ?? 0) : 0;
  const isHeadingBig = backTextLen <= 10;
  const isLongMeaning = !isBackJapanese && backTextLen > 45;
  const isTeFormBig = teFormLen <= 4;
  const backHeadingClass = isBackJapanese
    ? (card?.card_type === "phrase" ? getFontSize(backText, true) : BACK_JP_PINNED_SIZE)
    : isLongMeaning ? "text-base sm:text-lg" : isHeadingBig ? HEADING_BIG : HEADING_SMALL;

  const cardStats = card.scores?.[language === "en" ? "en_to_jp" : "jp_to_en"];
  const passCount = cardStats?.pass ?? 0;
  const failCount = cardStats?.fail ?? 0;

  return (
    <>
    <div className="w-full max-w-[320px] h-full [perspective:1000px] touch-none mx-auto">
      <motion.div
        style={{ x, rotate, opacity }}
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.7}
        onDragEnd={handleDragEnd}
        onPointerDown={() => { if (typeof window !== "undefined" && !/iPad|iPhone|iPod/.test(navigator.userAgent)) navigator.vibrate?.(10); }}
        className="relative w-full h-full cursor-grab active:cursor-grabbing mx-auto"
      >
        {/* --- REFINED: SUBTLE OVERLAYS --- */}
        <div className="absolute inset-0 pointer-events-none z-50 overflow-hidden rounded-3xl">
          {/* PASS (Right) - Using /10 for a very light emerald tint */}
          <motion.div
            style={{ opacity: passOpacity }}
            className="absolute inset-0 bg-emerald-500/10 flex items-center justify-center"
          >
            <span className="text-emerald-600/30 text-7xl font-black uppercase tracking-tighter -rotate-12">
              {t.pass}
            </span>
          </motion.div>

          {/* FAIL (Left) - Using /10 for a very light rose tint */}
          <motion.div
            style={{ opacity: failOpacity }}
            className="absolute inset-0 bg-rose-500/10 flex items-center justify-center"
          >
            <span className="text-rose-600/30 text-7xl font-black uppercase tracking-tighter rotate-12">
              {t.fail}
            </span>
          </motion.div>
        </div>
        {/* -------------------------------------- */}

        <motion.div
          // Use 'animate' directly linked to the prop
          animate={{ rotateY: isFlipped ? 180 : 0 }}
          // Add 'initial' to ensure it starts correctly
          initial={false}
          transition={{
            duration: 0.6,
            type: "spring",
            stiffness: 260,
            damping: 20,
          }}
          // Ensure this handler is using the prop function
          onClick={() => onFlip(!isFlipped)}
          className="relative w-full h-full"
          style={{ transformStyle: "preserve-3d", WebkitTransformStyle: "preserve-3d" } as React.CSSProperties}
        >
          {/* FRONT SIDE */}
          <div
            className="absolute inset-0 flex flex-col items-center justify-center bg-white rounded-3xl border-4 border-white shadow-2xl p-8 text-center overflow-hidden"
            style={{ backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden", transform: "translateZ(0)", WebkitTransform: "translateZ(0)" } as React.CSSProperties}
          >
            {onTogglePriority && (
              <button
                onClick={(e) => { e.stopPropagation(); onTogglePriority(); }}
                className="absolute top-4 right-4 z-10 p-2 rounded-full hover:bg-amber-50 active:scale-90 transition-all"
                title={isPriority ? "Remove from Priority" : "Add to Priority"}
              >
                <Star
                  size={20}
                  className={isPriority ? "text-amber-500" : "text-slate-300"}
                  fill={isPriority ? "currentColor" : "none"}
                />
              </button>
            )}
            <div className="flex-1 flex items-center justify-center w-full">
              <span
                className={`font-black text-slate-800 leading-tight break-words w-full 
    ${isReady ? "transition-all duration-300" : "transition-none"} 
    ${getFontSize(frontText, language === "jp")}`}
              >
                {frontText}
              </span>
            </div>
            <button
              onClick={(e) => handlePlayAudio(e, false)}
              className="mt-4 p-3 bg-slate-100 rounded-full hover:bg-indigo-100 transition active:scale-95"
            >
              🔊
            </button>
          </div>

          {/* BACK SIDE */}
          <div
            className="absolute inset-0 flex flex-col bg-indigo-600 text-white rounded-3xl shadow-2xl p-5 sm:p-8 text-center overflow-hidden"
            style={{
              transform: "rotateY(180deg) translateZ(0)",
              WebkitTransform: "rotateY(180deg) translateZ(0)",
              backfaceVisibility: "hidden",
              WebkitBackfaceVisibility: "hidden",
            } as React.CSSProperties}
          >
            {card?.jlpt_level && (
              <div className="absolute top-4 left-4 z-10">
                <span className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border ${JLPT_BADGE_COLOR[card.jlpt_level] ?? "bg-white/20 text-white border-white/10"}`}>
                  {card.jlpt_level}
                </span>
              </div>
            )}
            {card?.partOfSpeech && (
              <div className="absolute top-4 right-4 z-10">
                <span className="px-3 py-1 bg-white/20 rounded-full text-[10px] font-bold uppercase tracking-widest border border-white/10">
                  {card?.partOfSpeech}
                </span>
              </div>
            )}

            {/* The footer (example sentence + buttons) used to be a separate mt-auto
                sibling pinned to the bottom, outside this box — on a card whose
                badges/suru_meaning already filled it, that put the footer's own top
                border right where the last line of content was still rendering,
                looking like the text was cut off mid-line (接続). Folding everything
                into one column, sized by the shrink-to-fit effect above, keeps a real
                boundary between content and footer instead. overflow-hidden is a
                safety net only — the priority-ordered shrink effect above is what
                actually keeps this from ever needing it. */}
            {/* min-h-0: a flex child defaults to min-height:auto, which lets it grow
                taller than its allotted space to fit its own content instead of being
                capped — so scrollHeight and clientHeight stayed equal no matter how
                much this overflowed, the shrink-to-fit effect above never saw a
                mismatch to act on, and the fixed-height card outside this div just
                silently clipped whatever didn't fit. This is what makes clientHeight
                reflect the real available space so that check actually fires. */}
            {/* pt-8: the jlpt_level/partOfSpeech badges above are absolutely positioned
                (top-4, ~14px tall past this div's own padding edge) — without this, a
                vertically-centered block tall enough to nearly fill this container has
                near-zero top margin and sits right under those badges. This reserves
                real clearance unconditionally. */}
            <div className="flex-1 min-h-0 flex flex-col w-full pt-8">
              {/* Content group — centered within whatever space is left above the
                  footer below (which is shrink-0, a fixed sibling, not part of this
                  centered group) — so the footer's position no longer depends on how
                  much reading/heading/badge content there is above it; the Listen/
                  Lightbulb/Report row always lands in roughly the same place instead
                  of drifting with every card. */}
              <div className="flex-1 min-h-0 flex flex-col items-center justify-center w-full overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {(language === "jp" || language === "en") && card?.reading && (
                  <p className={`text-indigo-200 ${READING_SIZE} mb-2 font-medium tracking-wide animate-fade-in w-full shrink-0 whitespace-normal break-words leading-relaxed`}>
                    {card?.reading}
                  </p>
                )}

                {/* Kanji itself (isBackJapanese) is pinned, never shrunk. The English
                    meaning (backHeadingClass) is just big or small, from its own +
                    the te-form's length — see isHeadingBig above. */}
                <h2 className={`font-bold leading-tight break-words w-full shrink-0 ${backHeadingClass}`}>
                  {backText}
                </h2>

                {(card?.transitivity || card?.verb_type || card?.adjective_type) && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 mt-3">
                    {card?.partOfSpeech === "noun" && (card?.transitivity || card?.verb_type) && (
                      <span className="text-indigo-200 text-[10px] font-bold">{suruLabel(card.japanese)}:</span>
                    )}
                    {card?.transitivity && (
                      <span className="px-2.5 py-1 bg-white/15 rounded-full text-[9px] font-black uppercase tracking-widest border border-white/10">
                        {card.transitivity === "transitive" ? "Transitive" : "Intransitive"}
                      </span>
                    )}
                    {card?.verb_type && (
                      <span className="px-2.5 py-1 bg-white/15 rounded-full text-[9px] font-black uppercase tracking-widest border border-white/10">
                        {card.verb_type === "godan" ? "Godan" : card.verb_type === "ichidan" ? "Ichidan" : "Irregular"}
                      </span>
                    )}
                    {card?.adjective_type && (
                      <span className="px-2.5 py-1 bg-white/15 rounded-full text-[9px] font-black uppercase tracking-widest border border-white/10">
                        {card.adjective_type === "i" ? "い-adjective" : "な-adjective"}
                      </span>
                    )}
                  </div>
                )}
                {/* Only actual verbs — a suru-noun's te-form (勉強して) is redundant next
                    to its own badges + suru_meaning line right below. Also skipped for a
                    verb whose dictionary form itself ends in する (勉強する, 愛する, する
                    itself) — its te-form is always just that + して, entirely predictable,
                    unlike a godan/ichidan te-form's real sound change (読む→読んで) or even
                    来る→来て, which are worth showing. */}
                {showsTeForm && (
                  <p className={`text-indigo-200 ${isTeFormBig ? TE_FORM_BIG : TE_FORM_SMALL} mt-1.5 font-medium`}>
                    Te-form: <span className="text-white font-bold">{card.te_form}</span>
                  </p>
                )}
                {card?.suru_meaning && (
                  <p className="text-indigo-200 text-xs mt-1.5 font-medium line-clamp-2" title={card.suru_meaning}>
                    {suruLabel(card.japanese)}: <span className="text-white font-bold">{card.suru_meaning}</span>
                  </p>
                )}
              </div>

              {/* Footer — fixed position (shrink-0, not part of the centered group
                  above), so Listen/Lightbulb/Report always land in the same place. */}
              <div className="mt-4 pt-4 border-t border-indigo-400/50 w-full shrink-0">
                {card?.exampleSentence?.jp && (
                  <div className="mb-4 px-2 text-center">
                    {/* Always small and fixed — never a shrink lever. See SENTENCE_SIZE
                        above for why. */}
                    <p className={`${SENTENCE_SIZE} italic text-indigo-50 line-clamp-3 overflow-hidden break-words`}>
                      "{card.exampleSentence.jp}"
                    </p>
                    {card.exampleSentence.en && (
                      <p className={`${TRANSLATION_SIZE} text-indigo-200/80 mt-1 line-clamp-2 overflow-hidden break-words`}>
                        {card.exampleSentence.en}
                      </p>
                    )}
                  </div>
                )}

                <div className="flex justify-center items-center gap-4 relative">
                  <button
                    onClick={(e) => handlePlayAudio(e, true)}
                    className="p-2 bg-white/10 hover:bg-white/20 rounded-full transition-all border border-white/20 active:scale-95 text-sm"
                  >
                    🔊
                  </button>

                  <button
                    onClick={(e) => { e.stopPropagation(); setShowDetails(true); }}
                    className="p-2 bg-white/10 hover:bg-white/20 rounded-full transition-all border border-white/20"
                    title="Expand card details" aria-label="Expand card details"
                  >
                    <Expand size={15} />
                  </button>

                  <button
                    onClick={handleReport}
                    className="absolute right-[-10px] bottom-[-10px] text-[9px] font-black uppercase tracking-widest text-indigo-300/40 hover:text-white transition-colors p-2"
                  >
                    {t.report_issue}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </motion.div>
    </div>

    {showDetails && typeof document !== "undefined" && createPortal(
      <div className="fixed inset-0 z-[290] bg-black/60 flex items-end sm:items-center justify-center sm:p-4" onClick={() => { setShowDetails(false); setPracticeKey(null); }}>
        <section role="dialog" aria-modal="true" aria-label="Full flashcard details"
          onClick={(e) => e.stopPropagation()}
          className="bg-white text-slate-800 w-full sm:max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl p-5 sm:p-7 space-y-5 shadow-2xl"
          style={{ paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))" }}>
          <div className="flex justify-between items-start gap-3">
            <div>
              <p className="text-xs font-bold text-indigo-500 uppercase tracking-widest">Card details</p>
              <h2 className="text-3xl font-black break-words mt-1">{card.japanese}</h2>
              <p className="text-sm text-slate-500 break-words">{card.reading}</p>
            </div>
            <button onClick={() => { setShowDetails(false); setPracticeKey(null); }} aria-label="Close details" className="p-2 rounded-full bg-slate-100"><X size={20}/></button>
          </div>
          <p className="text-lg font-semibold break-words">{card.english}</p>
          <div className="flex justify-center">
            <span className="inline-flex items-center rounded-full bg-indigo-50 border border-indigo-100 px-3 py-1 text-[11px] font-bold text-indigo-700">
              {passCount + failCount > 0 ? Math.round((passCount / (passCount + failCount)) * 100) : 0}% accuracy
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            {([["Tries", passCount + failCount], ["Pass", passCount], ["Fail", failCount]] as const).map(([label, count]) => (
              <div key={label} className="rounded-xl bg-slate-100 p-3">
                <p className="text-xl font-black">{count}</p><p className="text-xs text-slate-500">{label}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">Statistics for {language === "en" ? "English → Japanese" : "Japanese → English"} study direction.</p>
          {(card.partOfSpeech || card.jlpt_level || card.verb_type || card.transitivity || card.adjective_type) && (
            <div className="flex flex-wrap gap-2 text-xs font-semibold">
              {[card.jlpt_level, card.partOfSpeech, card.verb_type, card.transitivity, card.adjective_type ? card.adjective_type + "-adjective" : null].filter(Boolean).map((value, index) => (
                <span key={index} className="rounded-full bg-indigo-50 text-indigo-700 px-3 py-1">{value}</span>
              ))}
            </div>
          )}
          {card.te_form && (
            <div className="rounded-2xl bg-indigo-50 p-4">
              <h3 className="font-bold text-indigo-800 mb-2">Te-form</h3>
              <p className="text-xl font-bold">{card.te_form}</p>
              {teExampleLoading && <p className="text-xs text-indigo-600 mt-2">Loading te-form example…</p>}
              {teExample && !teExampleLoading && (
                <div className="mt-3 space-y-1">
                  <p className="text-sm font-semibold text-indigo-900">{teExample.jp}</p>
                  <p className="text-xs text-indigo-700">{teExample.en}</p>
                </div>
              )}
              {teExampleError && !teExampleLoading && (
                <p className="text-xs text-indigo-600 mt-2">Example unavailable right now. Reopen to retry.</p>
              )}
            </div>
          )}
          {card.suru_meaning && <p className="text-sm"><strong>{suruLabel(card.japanese)}:</strong> {card.suru_meaning}</p>}
          {card.exampleSentence?.jp && (
            <div className="rounded-2xl bg-slate-50 p-4 space-y-2">
              <h3 className="font-bold">Example sentence</h3>
              <p className="text-base leading-relaxed">{card.exampleSentence.jp}</p>
              <p className="text-sm text-slate-500">{card.exampleSentence.en}</p>
            </div>
          )}
          {userId && (card.card_type ?? "vocabulary") === "vocabulary" && (
            practiceKey === `${userId}:${card.id}`
              ? <RealLifeContexts key={`${userId}:${card.id}`} userId={userId} cardId={card.id} defaultLevel={card.jlpt_level} />
              : <button type="button" onClick={() => setPracticeKey(`${userId}:${card.id}`)} className="w-full flex items-center justify-center gap-2 rounded-xl bg-indigo-600 text-white font-bold text-sm py-3 active:scale-95 transition-all">
                  <MessageCircle size={16} /> Use in real life
                </button>
          )}
          {KANJI_RE.test(card.japanese) && (
            <div className="rounded-2xl bg-amber-50 p-4 space-y-3">
              <div className="flex justify-between items-center gap-2">
                <h3 className="font-bold text-amber-900">Remember the kanji</h3>
                {!card.mnemonic && (
                  <button onClick={handleOpenMnemonic} className="rounded-lg bg-amber-200 text-amber-900 px-3 py-2 text-xs font-bold flex items-center gap-1">
                    <Lightbulb size={14}/> Generate tip
                  </button>
                )}
              </div>
              {card.mnemonic?.entries?.length ? card.mnemonic.entries.map((entry, index) => (
                <div key={index}>
                  <p className="text-xl font-bold">{entry.character}</p>
                  <p className="text-xs text-amber-700">Radicals: {entry.radicals}</p>
                  <p className="text-sm mt-1">{entry.story}</p>
                </div>
              )) : <p className="text-sm text-amber-800">Generate a memory tip to see kanji explanations here.</p>}
              {card.mnemonic?.origin && <p className="text-xs italic text-amber-700">{card.mnemonic.origin}</p>}
            </div>
          )}
        </section>
      </div>, document.body
    )}

    {/* Rendered via portal — the drag/flip motion.divs above apply CSS transforms,
        which would otherwise hijack position:fixed on any descendant and anchor
        this modal to the card instead of the viewport. */}
    {showMnemonic && typeof document !== "undefined" && createPortal(
      <>
        <div className="fixed inset-0 z-[300] bg-black/40" onClick={() => setShowMnemonic(false)} />
        <div
          className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[301] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border-t sm:border border-slate-100 p-6 w-full sm:max-w-sm max-h-[80vh] overflow-y-auto"
          style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
        >
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <Lightbulb size={16} className="text-amber-500" />
              <p className="text-slate-800 font-black text-sm uppercase tracking-tight">Remember this kanji</p>
            </div>
            <button onClick={() => setShowMnemonic(false)} className="text-slate-300 hover:text-slate-500 shrink-0">
              <X size={18} />
            </button>
          </div>

          {mnemonicLoading && (
            <div className="flex items-center gap-2 text-sm text-slate-400 py-6 justify-center">
              <Loader2 size={16} className="animate-spin" />
              <span>Generating kanji memory tip…</span>
            </div>
          )}

          {!mnemonicLoading && mnemonicError && (
            <p className="text-center text-rose-500 text-xs font-bold py-6">{mnemonicError}</p>
          )}

          {!mnemonicLoading && !mnemonicError && card.mnemonic && (
            <div className="space-y-4">
              {card.mnemonic.entries.map((entry, i) => (
                <div key={i} className="bg-slate-50 rounded-2xl p-4">
                  <p className="text-3xl font-black text-slate-800 mb-2">{entry.character}</p>
                  <p className="text-[9px] font-black uppercase tracking-widest text-indigo-500 mb-1">
                    Radicals
                  </p>
                  <p className="text-sm text-slate-600 leading-snug mb-3">{entry.radicals}</p>
                  <p className="text-[9px] font-black uppercase tracking-widest text-amber-500 mb-1">
                    Memory Tip
                  </p>
                  <p className="text-sm text-slate-700 font-medium leading-snug">{entry.story}</p>
                </div>
              ))}
              {card.mnemonic.origin && (
                <p className="text-xs text-slate-400 italic leading-snug pt-1">{card.mnemonic.origin}</p>
              )}
            </div>
          )}
        </div>
      </>,
      document.body,
    )}
    </>
  );
}
