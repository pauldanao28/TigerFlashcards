"use client";
import SourceStudy from "@/components/SourceStudy";
import CardMetadataFilters from "@/components/CardMetadataFilters";
import { availableSituationTags, cardMatchesMetadata, type CardType } from "@/lib/cardMetadata";
import { usePathname } from "next/navigation";
import { createStudyReadGate, STUDY_DECK_TTL_MS, STUDY_RETENTION_TTL_MS, studyDeckScope, studyDeckMarkerKey, readStudyDeckMarker, signalStudyDeckMutation, STUDY_DECK_MUTATION_EVENT, assertStudyReadCurrent, withStudyReadTimeout, readStudyPages, studyDeckSnapshotFresh, type StudyDeckFreshness } from "@/lib/studyReadGate";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import Link from "next/link";
import { User } from "@supabase/supabase-js";
import { supabase, createScopedReadClient } from "@/lib/supabase";
import { scopedReadToken, settleBeforeAbort } from "@/lib/cardsCriticalRead";
import { createStudyHistoryCache, type HistoryScope } from "@/lib/studyHistoryCache";
import { notifyFriendsGoalMet } from "@/lib/push";
import { STREAK_MILESTONES } from "@/lib/notificationText";
import AchievementCelebration from "@/components/AchievementCelebration";
import { claimCelebration, JLPT_BADGE_LEVELS, MAJOR_STREAKS, singaporeDay, type ExtraCelebration } from "@/lib/celebrations";
import ShareButton from "@/components/ShareButton";
import { translations } from "@/lib/languages";
import { calculateGlobalStats } from "@/lib/stats";
import { rollingAvg, vocabMastery, JLPT_VOCAB_INCREMENT } from "@/lib/scoring";
import { FILTERABLE_PARTS_OF_SPEECH } from "@/lib/textNormalize";
import { isRedundantSuruMeaning } from "@/lib/verbConjugation";
import { useFriendsContext } from "@/context/FriendsContext";
import { authedFetch } from "@/lib/authedFetch";
import { useAppAlert } from "@/context/AlertContext";

import Auth from "@/components/Auth";
import Logo from "@/components/Logo";
import Flashcard from "@/components/Flashcard";
import { getCardLearningStatus, LEARNING_STATUS_LABEL, LEARNING_STATUS_STYLE } from "@/lib/cardLearningStatus";
import MiniFlashcard from "@/components/MiniFlashcard";
import OnboardingModal from "@/components/OnboardingModal";
import LoadingScreen from "@/components/LoadingScreen";
import CoachMarks from "@/components/CoachMarks";
import { SocialDock } from "@/components/SocialDock";
import SocialToast from "@/components/SocialToast";
import BadgeToast from "@/components/BadgeToast";
import SentenceQuiz from "@/components/SentenceQuiz";
import ListeningQuiz from "@/components/ListeningQuiz";
import AddWordsSheet from "@/components/AddWordsSheet";
import { FlashcardData } from "@/lib/types";
import { getRecentlyReviewedPeek } from "@/lib/recentlyReviewedPeek";
import { upsertScoreOrQueue, flushScoreQueue, readScoreQueue } from "@/lib/offlineScoreQueue";
import {readWeakIds,signalWeakWordsMutation,WEAK_WORDS_UPDATED,reconcileStreakCached,invalidateStreak,invalidateBadges,checkBadgesCached,takeAwardedBadges} from "@/lib/activityReads";
import {createMutationCoalescer,sgActivityDay} from "@/lib/activityReadCache";
import { createStudyScoreFence, type StudyScorePayload } from "@/lib/studyScoreFence";
import { enqueueReview, flushReviewQueue, readReviewQueue } from "@/lib/offlineReviewQueue";
import { useIsMiniViewport } from "@/lib/useMiniViewport";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, History, Star, X, Menu, Zap, ExternalLink, Filter, Volume2, WifiOff, Check, ChartNoAxesColumn } from "lucide-react";
import { DAILY_STUDY_GOAL as DAILY_GOAL, studyGoalDay, studyGoalBounds, studyGoalProgress, canonicalStudyEventId, rememberStudyGoalIds } from "@/lib/dailyStudyGoal";
const MASTERY_MIN_TRIES = 5;
const PRIORITY_CAP = 30;
const MASTERED_GOAL = 20;
const REVIEW_TARGET = 100;

const JLPT_BAR_COLOR: Record<"N5" | "N4" | "N3" | "N2" | "N1", string> = {
  N5: "bg-emerald-500",
  N4: "bg-sky-500",
  N3: "bg-amber-500",
  N2: "bg-orange-500",
  N1: "bg-rose-500",
};
const JLPT_BAR_LIGHT_COLOR: Record<"N5" | "N4" | "N3" | "N2" | "N1", string> = {
  N5: "bg-emerald-200",
  N4: "bg-sky-200",
  N3: "bg-amber-200",
  N2: "bg-orange-200",
  N1: "bg-rose-200",
};
const JLPT_BADGE_COLOR: Record<"N5" | "N4" | "N3" | "N2" | "N1", string> = {
  N5: "bg-emerald-100 text-emerald-700 border-emerald-200",
  N4: "bg-sky-100 text-sky-700 border-sky-200",
  N3: "bg-amber-100 text-amber-700 border-amber-200",
  N2: "bg-orange-100 text-orange-700 border-orange-200",
  N1: "bg-rose-100 text-rose-700 border-rose-200",
};

interface StudyCacheEntry {
  userId: string;
  cards: FlashcardData[];
  deckId: string | null;
  currentCard: FlashcardData | null;
}
let _studyCache: StudyCacheEntry | null = null;
let _studyDeckFresh: StudyDeckFreshness | null = null;
const _studyScoreFence=createStudyScoreFence();
function overlayLocalScore(card:FlashcardData,scope:string|null):FlashcardData{
  const local=scope?_studyScoreFence.latest(scope,card.id):undefined;
  if(!local)return card;
  return {...card,scores:local.scores_json as FlashcardData["scores"],last_reviewed_at:local.updated_at,
    reflex_time_total_ms:local.reflex_time_total_ms??card.reflex_time_total_ms,
    reflex_attempts:local.reflex_attempts??card.reflex_attempts};
}

// _studyCache alone only makes re-mounting the component instant *within the same
// browser/app session* — it's a plain module variable, so a cold app restart (the
// common case: closing and reopening the installed PWA) always starts from nothing
// and pays the full network round trip before showing a single card. Persisting to
// localStorage lets that cold start render instantly from yesterday's cards
// (fetchInitialData above still runs and silently replaces it once the real fetch
// lands — see the "only show the spinner if we have NO cards" comment there), the
// same stale-then-refresh approach the service worker already uses for HTML.
//
// Split into two keys, not one: `cards` is the big one (a deck can be 1000+ rows)
// and only changes when freshly fetched, while `current` is tiny and changes on
// every single card reviewed — writing the whole deck back to localStorage on every
// flip would be real, pointless work on every review.
// Cards tab keeps a short-lived snapshot. A local review or priority change
// invalidates it so switching tabs never displays knowingly stale scores.
function invalidateCardsTabSnapshot(userId: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(`flashkado-cards-cache-${userId}`);
    localStorage.setItem(`flashkado-cards-invalidated-${userId}`, String(Date.now()));
  }
  catch { /* Storage may be unavailable. */ }
}
const studyCardsKey = (userId: string) => `flashkado_study_cards_v3_${userId}`;
const studyCurrentKey = (userId: string) => `flashkado_study_current_${userId}`;
const reflexModeKey = (userId: string) => `flashkado_reflex_mode_${userId}`;
let _studyCacheHydrationAttemptedFor: string | null = null;

function getStudyCache(userId: string): StudyCacheEntry | null {
  if (_studyCache?.userId === userId) return _studyCache;
  if (_studyCacheHydrationAttemptedFor === userId || typeof window === "undefined") return null;
  _studyCacheHydrationAttemptedFor = userId;
  try {
    const cardsRaw = localStorage.getItem(studyCardsKey(userId));
    if (!cardsRaw) return null;
    const { deckId, cards } = JSON.parse(cardsRaw) as { deckId: string | null; cards: FlashcardData[] };
    let currentCard: FlashcardData | null = null;
    try {
      const currentRaw = localStorage.getItem(studyCurrentKey(userId));
      if (currentRaw) currentCard = JSON.parse(currentRaw);
    } catch { /* corrupt/missing — fine, fetchInitialData picks a card anyway */ }
    const entry: StudyCacheEntry = { userId, cards, deckId, currentCard };
    _studyCache = entry;
    return entry;
  } catch {
    return null; // corrupt JSON, private-mode storage block, etc. — just fetch fresh
  }
}

function persistStudyCards(userId: string, deckId: string | null, cards: FlashcardData[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(studyCardsKey(userId), JSON.stringify({ deckId, cards }));
  } catch { /* quota exceeded or storage blocked — not worth surfacing to the user */ }
}

function persistStudyCurrentCard(userId: string, currentCard: FlashcardData | null) {
  if (typeof window === "undefined" || !currentCard) return;
  try {
    localStorage.setItem(studyCurrentKey(userId), JSON.stringify(currentCard));
  } catch { /* ignore */ }
}

// Device-local (not per-user — a shared master_cards row's grammar fields don't depend
// on who's asking) record of which card ids have already had a verb/adjective grammar
// lookup attempted, so a plain noun that turned out not to be suru-capable isn't
// re-checked against Jisho every single session. Module-level cache avoids re-parsing
// localStorage on every StudyView re-render; only the first call per page load actually
// touches localStorage.
// Bumped to -v2 when suru_meaning was added — cards already checked under -v1 have
// their other grammar fields filled but never got a chance at suru_meaning, so this
// forces one clean re-sweep per device rather than leaving them stuck forever.
// Bumped to -v3 when suru_meaning's format was fixed (capped length, "/" separator) —
// cards already checked under -v2 had a stale long/comma-joined value cached as
// "filled" and would never retry, so this forces one more clean re-sweep per device.
// Bumped to -v4 when the redundant-meaning filter (isRedundantSuruMeaning) was added —
// same reasoning, cards filled under -v3 may have a suru_meaning that's basically a
// restatement of the noun's own meaning and would otherwise never get re-evaluated.
const GRAMMAR_FILL_CACHE_KEY = "flashkado-grammar-fill-checked-v4";
let _grammarFillCache: Set<string> | null = null;
function getGrammarFillCache(): Set<string> {
  if (_grammarFillCache) return _grammarFillCache;
  _grammarFillCache = new Set();
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(GRAMMAR_FILL_CACHE_KEY);
      if (raw) (JSON.parse(raw) as string[]).forEach((id) => _grammarFillCache!.add(id));
    } catch { /* corrupt/unavailable — start fresh */ }
  }
  return _grammarFillCache;
}
function persistGrammarFillCache(cache: Set<string>) {
  try { localStorage.setItem(GRAMMAR_FILL_CACHE_KEY, JSON.stringify([...cache])); } catch { /* ignore */ }
}

function getNextPriorityCard(
  allCards: FlashcardData[],
  lang: "jp" | "en",
  lastCardId?: string,
): FlashcardData | null {
  if (allCards.length === 0) return null;
  const mode = lang === "jp" ? "jp_to_en" : "en_to_jp";

  const getScore = (c: FlashcardData) => c.scores?.[mode]?.percent || 0;
  const getTries = (c: FlashcardData) => c.scores?.[mode]?.total || 0;

  // Priority words get a strong (not absolute) pull toward the front of rotation,
  // independent of their actual score — that's the whole point of starring one.
  const priorityCards = allCards.filter((c) => c.is_priority && c.id !== lastCardId);
  if (priorityCards.length > 0 && Math.random() < 0.4) {
    return priorityCards[Math.floor(Math.random() * priorityCards.length)];
  }

  // Random tiebreaker, not just score — Array.sort is stable, and ties at the same
  // score (overwhelmingly 0%, for the many never-tried/deeply-struggling cards) are
  // extremely common in a large deck. Without this, whichever cards happened to sort
  // first by original array order would always win the weakest-pool cutoff below,
  // permanently shutting the rest of an equally-weak tie group out of it.
  const sorted = [...allCards].sort((a, b) => getScore(a) - getScore(b) || Math.random() - 0.5);
  // Scales with deck size instead of a flat 10 — a fixed count made sense for a small
  // deck, but on a few-thousand-card deck it meant only ~10 cards (often the same ones
  // every session, since Array.sort is stable and ties are extremely common at 0%)
  // ever got the "weakest" 50%-of-rolls boost, while every other unmastered or
  // never-tried card — hundreds or thousands of them — was stuck splitting the much
  // smaller "regular" bucket's 25%, making any single one of them rare to ever see.
  const weakestPoolSize = Math.max(10, Math.ceil(allCards.length * 0.1));
  const weakestCards = sorted.slice(0, weakestPoolSize);
  const weakestIds = new Set(weakestCards.map((c) => c.id));

  const easyCards = allCards.filter(
    (c) => getScore(c) >= 80 && getTries(c) >= 5,
  );
  const easyIds = new Set(easyCards.map((c) => c.id));

  const almostMasteredCards = allCards.filter(
    (c) => !weakestIds.has(c.id) && !easyIds.has(c.id) && getScore(c) >= 60 && getTries(c) >= 3,
  );
  const almostIds = new Set(almostMasteredCards.map((c) => c.id));

  const regularCards = allCards.filter(
    (c) => !weakestIds.has(c.id) && !easyIds.has(c.id) && !almostIds.has(c.id),
  );

  // weights: 50% weakest, 20% almost mastered, 25% regular, 5% easy
  // if almost mastered is empty, shift its 20% to weakest → 70/25/5
  const almostThreshold = almostMasteredCards.length ? 0.70 : 0.50;
  const roll = Math.random();
  let pool =
    roll < 0.50 && weakestCards.length
      ? weakestCards
      : roll < almostThreshold && almostMasteredCards.length
        ? almostMasteredCards
        : roll < 0.95 && regularCards.length
          ? regularCards
          : easyCards.length
            ? easyCards
            : allCards;

  const filtered = pool.filter((c) => c.id !== lastCardId);
  return filtered.length
    ? filtered[Math.floor(Math.random() * filtered.length)]
    : allCards[0];
}



// Combined pass-rate across both study directions, for a single at-a-glance score.
function cardOverallPercent(c: FlashcardData): number {
  const jp = c.scores?.jp_to_en;
  const en = c.scores?.en_to_jp;
  const pass = (jp?.pass || 0) + (en?.pass || 0);
  const total = (jp?.total || 0) + (en?.total || 0);
  return total > 0 ? Math.round((pass / total) * 100) : 0;
}


export default function StudyView({ compact = false }: { compact?: boolean } = {}) {
  const [showSourceStudy,setShowSourceStudy]=useState(false);
  const active = usePathname() === "/study";
  const { user, loading } = useAuth();
  const { showAlert } = useAppAlert();
  const shownGenerateLimitAlertRef = useRef(false);
  // Auto-switches to Mini Mode when a desktop browser window gets resized small —
  // separate from `compact`, which is forced on by the ?mini=1 popup player.
  const autoMiniViewport = useIsMiniViewport();
  const isMiniMode = compact || autoMiniViewport;
  // --- 1. State Management ---
  const [hasOnboarded, setHasOnboarded] = useState<boolean | null>(null);

  // Offline-safe studying: a graded answer's own score write queues itself (see
  // offlineScoreQueue.ts) instead of being lost when there's no connection — this
  // just tracks connectivity and the queue's size so the UI can show it. Initial
  // value reads navigator.onLine directly rather than defaulting to true, so a cold
  // app launch with no connection (e.g. opening it mid-flight) shows the banner
  // immediately instead of only after the first failed request.
  const [isOnline, setIsOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const reviewStorageWarningShownRef = useRef(false);
  // Brief "✓ Synced" nudge after a flush actually clears something out of the
  // queue — replaces a persistent "Syncing…" pill, which stuck around distractingly
  // long on a slow connection for something the user never needs to act on.
  const [justSyncedCount, setJustSyncedCount] = useState<number | null>(null);

  const cached = user ? getStudyCache(user.id) : null;
  const hasCachedData = !!cached && cached.cards.length > 0;
  const [cards, setCards] = useState<FlashcardData[]>(() => cached?.cards.map(card=>overlayLocalScore(card,cached.deckId?studyDeckScope(cached.userId,cached.deckId):null)) ?? []);
  const [currentCard, setCurrentCard] = useState<FlashcardData | null>(() => cached?.currentCard ? overlayLocalScore(cached.currentCard,cached.deckId?studyDeckScope(cached.userId,cached.deckId):null) : null);
  const [defaultDeckId, setDefaultDeckId] = useState<string | null>(() => cached?.deckId ?? null);

  const [dataLoading, setDataLoading] = useState(!hasCachedData);
  const partialDeckLoadingRef = useRef(false);
  const [deckLoadError, setDeckLoadError] = useState(false);
  const deckReadGate=useRef(createStudyReadGate());
  const retentionReadGate=useRef(createStudyReadGate());
  const studyAccountRef=useRef(user?.id??null);
  studyAccountRef.current=user?.id??null;
  const deckOwnerRef=useRef(cached?.userId??null);
  const renderedDeckOwner=deckOwnerRef.current;
  const lastStudyAccountRef=useRef(user?.id??null);
  const deckScopeRef=useRef<string|null>(null);
  deckScopeRef.current=user?.id&&defaultDeckId&&renderedDeckOwner===user.id?studyDeckScope(user.id,defaultDeckId):null;
  const activeRef=useRef(active);activeRef.current=active;
  const lastMarker=useRef({userId:"",value:""}); 
  const refreshDeckRef=useRef<(force?:boolean)=>void>(()=>{});
  const scoreMountedRef=useRef(true);
  useEffect(()=>{scoreMountedRef.current=true;return()=>{scoreMountedRef.current=false;};},[]);
  const completeDeckRef = useRef(cached ? { userId: cached.userId, deckId: cached.deckId } : null);
  const [aiLoading, setAiLoading] = useState(false); // AI Syncing
  const [hasLoadedOnce, setHasLoadedOnce] = useState(hasCachedData);
  // Auth usually resolves after the component's first render. Restore the
  // persisted full deck then, not only the currently selected card; otherwise
  // a cold PWA launch ignores its offline cache and waits for network requests.
  useEffect(() => {
    const account=user?.id??null;
    if(lastStudyAccountRef.current!==account){
      lastStudyAccountRef.current=account;
      deckReadGate.current.cancel();retentionReadGate.current.cancel();
      completeDeckRef.current=null;deckOwnerRef.current=null;currentCardRef.current=null;
      setDefaultDeckId(null);setCards([]);setCurrentCard(null);setIsFlipped(false);
      setHasLoadedOnce(false);setDataLoading(!!account);
    }
    if (!user?.id) return;
    const saved = getStudyCache(user.id);
    if (!saved?.deckId || !saved.cards.length) return;
    if (completeDeckRef.current?.userId === user.id &&
        completeDeckRef.current?.deckId === saved.deckId) return;
    completeDeckRef.current = { userId: user.id, deckId: saved.deckId };
    deckOwnerRef.current=user.id;
    setDefaultDeckId(saved.deckId);
    const restored=saved.cards.map(card=>overlayLocalScore(card,studyDeckScope(user.id,saved.deckId!)));
    setCards(restored);
    setCurrentCard(saved.currentCard ? overlayLocalScore(saved.currentCard,studyDeckScope(user.id,saved.deckId!)) : getNextPriorityCard(restored, "jp"));
    setHasLoadedOnce(true);
    setDataLoading(false);
  }, [user?.id]);


  const [language, setLanguage] = useState<"en" | "jp">("jp");
  // Last-ten dots are a secondary, exact-ID read; no change to grade writes.
  type RecentReview = HistoryScope & { results: boolean[]; fresh: boolean; pending: boolean; freshUntil: number | null };
  const recentReviewCache = useRef(createStudyHistoryCache(() => typeof window === "undefined" ? undefined : window.sessionStorage));
  const [recentCardReviews, setRecentCardReviews] = useState<RecentReview | null>(null);
  const [recentReviewVersion, setRecentReviewVersion] = useState(0);
  const reviewForceSeen = useRef(0);
  const currentReviewDirection = language === "jp" ? "jp_to_en" : "en_to_jp";
  const historyScopeRef = useRef<HistoryScope|null>(null);
  historyScopeRef.current = user?.id && currentCard?.id && deckOwnerRef.current === user.id
    ? { account:user.id,cardId:currentCard.id,direction:currentReviewDirection } : null;
  const historyScopeCurrent=(scope:HistoryScope)=>studyAccountRef.current===scope.account&&
    historyScopeRef.current?.account===scope.account&&historyScopeRef.current?.cardId===scope.cardId&&historyScopeRef.current?.direction===scope.direction;
  const historyReadAllowed=(account:string)=>studyAccountRef.current===account&&activeRef.current&&
    navigator.onLine&&document.visibilityState==="visible";
  useEffect(()=>{
    const account=user?.id??null,cache=recentReviewCache.current;
    cache.activate(account);setRecentCardReviews(null);
    if(!account)return;
    // Even a fast A→B→A auth transition invalidates the old read generation.
    let revoked=false;
    const {data:{subscription}}=supabase.auth.onAuthStateChange((event,session)=>{
      if(event==="SIGNED_OUT"||event==="PASSWORD_RECOVERY"||session?.user.id!==account){
        revoked=true;cache.reset(null);setRecentCardReviews(null);return;
      }
      if(revoked&&event==="SIGNED_IN"){revoked=false;cache.activate(account);setRecentReviewVersion(v=>v+1);}
    });
    return()=>{subscription.unsubscribe();cache.suspend();};
  },[user?.id]);
  useEffect(()=>{
    const scope=historyScopeRef.current,cache=recentReviewCache.current;
    if(!scope||!active){setRecentCardReviews(null);return;}
    let cancelled=false,lastAmbient=0;
    const current=()=>!cancelled&&historyScopeCurrent(scope);
    const publish=(view:ReturnType<typeof cache.peek>)=>{if(current())setRecentCardReviews(view?{...scope,...view}:null);};
    const refresh=async(force=false)=>{
      if(!current())return;
      // Old boolean-only values are display-only; never merge them with IDs.
      let legacy:boolean[]|undefined;
      try{
        const raw=sessionStorage.getItem("study_last10_"+scope.account+":"+scope.cardId+":"+scope.direction);
        const parsed:unknown=raw?JSON.parse(raw):null;
        if(Array.isArray(parsed)&&parsed.length<=10&&parsed.every(v=>typeof v==="boolean"))legacy=parsed;
      }catch{}
      cache.observeQueued(scope.account,readReviewQueue(scope.account).filter(v=>v?.cardId===scope.cardId&&v?.direction===scope.direction));
      publish(cache.peek(scope,legacy));
      if(!historyReadAllowed(scope.account)){cache.suspend();publish(cache.peek(scope,legacy));return;}
      const view=await cache.read(scope,signal=>withStudyReadTimeout(signal,10000,inner=>settleBeforeAbort((async()=>{
        const {data:session,error:sessionError}=await supabase.auth.getSession();
        if(sessionError||inner.aborted||!historyReadAllowed(scope.account))throw Error("Recent review session changed");
        const token=scopedReadToken(session.session,scope.account);
        const client=createScopedReadClient(async()=>{if(inner.aborted||!historyReadAllowed(scope.account))throw Error("Recent review session changed");return token;});
        // Original account and exact card/direction, never an anonymous read.
        const {data,error}=await client.from("study_review_events")
          .select("id,client_event_id,reviewed_at,passed").eq("user_id",scope.account).eq("card_id",scope.cardId)
          .eq("direction",scope.direction).order("reviewed_at",{ascending:false}).order("id",{ascending:false}).limit(10).abortSignal(inner);
        if(error||!data)throw Error("Recent review history unavailable");
        return data;
      })(),inner)),()=>historyReadAllowed(scope.account),force);
      if(view)publish(view);
    };
    const ambient=()=>{if(!historyReadAllowed(scope.account))return;const t=Date.now();if(t-lastAmbient<1000)return;lastAmbient=t;void refresh(true);};
    const visibility=()=>{if(document.visibilityState!=="visible"){cache.suspend();publish(cache.peek(scope));return;}ambient();};
    const offline=()=>{cache.suspend();publish(cache.peek(scope));};
    const storage=(event:StorageEvent)=>{
      if(event.key==="flashkado_review_event_queue_"+scope.account&&current()){
        // Capture a same-owner immutable queue change; a stale empty response
        // cannot erase our exact overlay, and this does not force a SELECT.
        try{const q:unknown=event.newValue?JSON.parse(event.newValue):[];if(Array.isArray(q))cache.observeQueued(scope.account,q);}catch{}
        publish(cache.peek(scope));
      }
    };
    const manual=reviewForceSeen.current!==recentReviewVersion;reviewForceSeen.current=recentReviewVersion;
    void refresh(manual);
    window.addEventListener("focus",ambient);window.addEventListener("online",ambient);window.addEventListener("offline",offline);
    window.addEventListener("storage",storage);document.addEventListener("visibilitychange",visibility);
    return()=>{cancelled=true;window.removeEventListener("focus",ambient);window.removeEventListener("online",ambient);window.removeEventListener("offline",offline);
      window.removeEventListener("storage",storage);document.removeEventListener("visibilitychange",visibility);};
  },[user?.id,currentCard?.id,currentReviewDirection,recentReviewVersion,active,renderedDeckOwner]);
  useEffect(()=>{if(!active)recentReviewCache.current.suspend();},[active]);
  // One UI-only expiry alarm, never a history fetch/poll. Downgrade the
  // presentation if the learner stays on a card beyond the freshness window.
  useEffect(()=>{
    if(!recentCardReviews?.freshUntil)return;
    const scope:HistoryScope={account:recentCardReviews.account,cardId:recentCardReviews.cardId,direction:recentCardReviews.direction};
    const timer=window.setTimeout(()=>{
      if(!historyScopeCurrent(scope))return;
      const view=recentReviewCache.current.peek(scope);
      setRecentCardReviews(view?{...scope,...view}:null);
    },Math.max(0,recentCardReviews.freshUntil-Date.now())+1);
    return()=>window.clearTimeout(timer);
  },[recentCardReviews?.account,recentCardReviews?.cardId,recentCardReviews?.direction,recentCardReviews?.freshUntil]);

  const [streak, setStreak] = useState(0);
  const [sessionStreak, setSessionStreak] = useState(0);
  // Existing immutable remote IDs + queued IDs (never legacy unscoped progress).
  const [goalSnapshot,setGoalSnapshot]=useState<{account:string;day:string;count:number;confirmed:number;pending:boolean;verified:boolean}|null>(null);
  const goalKnownRef=useRef<{account:string;day:string;ids:string[];checked:number}|null>(null);
  const goalDay=studyGoalDay();
  const usableGoal=goalSnapshot?.account===user?.id&&goalSnapshot?.day===goalDay?goalSnapshot:null;
  const dailyProgress=usableGoal?.count??0;
  const refreshGoalLocal=useCallback((account:string)=>{
    const day=studyGoalDay();
    if(studyAccountRef.current!==account)return studyGoalProgress(day,[],[]);
    let known=goalKnownRef.current;
    if(!known||known.account!==account||known.day!==day)known={account,day,ids:[],checked:0};
    const ids=rememberStudyGoalIds(account,day,known.ids);
    goalKnownRef.current={...known,ids};
    const progress=studyGoalProgress(day,ids,readReviewQueue(account));
    setGoalSnapshot(old=>old?.account===account&&old.day===day&&old.count===progress.count&&old.confirmed===progress.confirmed&&old.pending===progress.pending&&old.verified===!!known.checked?old:{account,day,...progress,verified:!!known.checked});
    return progress;
  },[]);
  useEffect(()=>{
    const account=user?.id;if(!account||!active)return;
    let cancelled=false,busy=false,lastAttempt=0;
    const sync=async()=>{
      if(cancelled||studyAccountRef.current!==account||!activeRef.current)return;
      refreshGoalLocal(account);
      if(!navigator.onLine||document.visibilityState!=="visible"||busy)return;
      const day=studyGoalDay(),known=goalKnownRef.current;
      if(known?.day===day&&known.checked&&Date.now()-known.checked<180000)return;
      if(Date.now()-lastAttempt<15000)return;
      busy=true;lastAttempt=Date.now();
      try{
        const {start,end}=studyGoalBounds(day);
        const {data,error}=await supabase.from("study_review_events").select("id,client_event_id").eq("user_id",account).eq("passed",true).gte("reviewed_at",start).lt("reviewed_at",end).order("reviewed_at",{ascending:false}).order("id",{ascending:false}).limit(DAILY_GOAL).abortSignal(AbortSignal.timeout(10000));
        if(error||cancelled||studyAccountRef.current!==account||day!==studyGoalDay())return;
        const ids=rememberStudyGoalIds(account,day,(data??[]).map(canonicalStudyEventId));
        goalKnownRef.current={account,day,ids,checked:Date.now()};
        refreshGoalLocal(account);
      }catch{/* Keep known IDs and queued events, not false verified zero. */}
      finally{busy=false;}
    };
    const onStorage=(event:StorageEvent)=>{if(event.key?.includes(account))refreshGoalLocal(account);};
    void sync();const timer=window.setInterval(()=>void sync(),15000);
    window.addEventListener("focus",sync);window.addEventListener("online",sync);window.addEventListener("storage",onStorage);document.addEventListener("visibilitychange",sync);
    return()=>{cancelled=true;window.clearInterval(timer);window.removeEventListener("focus",sync);window.removeEventListener("online",sync);window.removeEventListener("storage",onStorage);document.removeEventListener("visibilitychange",sync);};
  },[user?.id,active,refreshGoalLocal]);
  // Existing Mastered Today and Review Target counters remain independent.
  const [masteredToday, setMasteredToday] = useState(0);
  const [reviewsToday, setReviewsToday] = useState(0);
  type RetentionResult={sevenPass:number;sevenTotal:number;thirtyPass:number;thirtyTotal:number};
  const [retentionByAccount,setRetentionByAccount]=useState<{userId:string;value:RetentionResult}|null>(null);
  const returnRetention=retentionByAccount?.userId===user?.id?retentionByAccount?.value:null;
  const markRetentionDirty=useCallback((userId:string)=>{retentionReadGate.current.invalidate(userId);invalidateStreak(userId);invalidateBadges(userId);},[]);
  const refreshReturnRetention=useCallback(async(force=false)=>{
    if(!user?.id||!activeRef.current||!navigator.onLine)return;
    const id=user.id,gate=retentionReadGate.current,ticket=gate.begin(id,STUDY_RETENTION_TTL_MS,force,true);
    if(!ticket)return;
    let success=false;
    try{
      const {data,error}=await withStudyReadTimeout(ticket.controller.signal,20000,signal=>supabase.rpc("get_study_retention").abortSignal(signal));
      if(!gate.isCurrent(ticket)||studyAccountRef.current!==id||!activeRef.current)return;
      if(error){console.warn("Return recall unavailable:",error.message);return;}
      const row=data?.[0];
      setRetentionByAccount({userId:id,value:{sevenPass:Number(row?.seven_pass)||0,sevenTotal:Number(row?.seven_total)||0,
        thirtyPass:Number(row?.thirty_pass)||0,thirtyTotal:Number(row?.thirty_total)||0}});success=true;
    }catch(error){if(gate.isCurrent(ticket))console.warn("Return recall unavailable:",error);}
    finally{gate.finish(ticket,success);}
  },[user?.id]);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [profileAvatar, setProfileAvatar] = useState<string | null>(null);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isSocialOpen, setIsSocialOpen] = useState(false);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [pendingWordCount, setPendingWordCount] = useState(0);
  const [blocklist, setBlocklist] = useState<string[]>([]);
  const [historyOwner, setHistoryOwner] = useState<{ userId: string; deckId: string } | null>(null);
  const [peekCardId, setPeekCardId] = useState<string | null>(null);
  const historyOpenRef = useRef(false);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const peekBackRef = useRef<HTMLButtonElement>(null);
  const peekReturnRef = useRef<HTMLButtonElement | null>(null);
  const studyMainRef = useRef<HTMLElement>(null);
  const [showQuickSettings, setShowQuickSettings] = useState(false);
  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const { friends, fetchFriends, socialToast, dismissSocialToast } = useFriendsContext();
  const [showStreakBanner, setShowStreakBanner] = useState(false);
  const [goalStreak, setGoalStreak] = useState(0);
  // Recap-only optimistic preview; never write a provisional number to the
  // profile or global streak. The server response remains authoritative.
  const [previewStreak, setPreviewStreak] = useState<number | null>(null);
  const [previewIncrement, setPreviewIncrement] = useState(false);
  const [streakSyncing, setStreakSyncing] = useState(false);
  const streakSyncingRef = useRef(false);
  streakSyncingRef.current = streakSyncing;
  const [streakSyncFailed, setStreakSyncFailed] = useState(false);
  const [sessionCards, setSessionCards] = useState(0);
  const [sessionPass, setSessionPass] = useState(0);
  const [sessionNewMastered, setSessionNewMastered] = useState(0);
  // All fullscreen achievements share one FIFO queue, including the existing
  // 10-Remembered recap. Only the front event is rendered at a time.
  const [celebrationQueue, setCelebrationQueue] = useState<({ kind: "remembered" } | ExtraCelebration)[]>([]);
  const activeCelebration = celebrationQueue[0] ?? null;
  const showRecap = activeCelebration?.kind === "remembered";
  const dismissCelebration = () => setCelebrationQueue(prev => prev.slice(1));
  const enqueueExtra = (event: ExtraCelebration, key: string) => {
    if (!user || !claimCelebration(user.id, key)) return;
    setCelebrationQueue(prev => [...prev, event]);
  };
  const [recapAnimCards, setRecapAnimCards] = useState(0);
  const [recapAnimAccuracy, setRecapAnimAccuracy] = useState(0);
  const [recapAnimMastered, setRecapAnimMastered] = useState(0);
  const [comboToast, setComboToast] = useState<string | null>(null);
  const [reflexToggleToast, setReflexToggleToast] = useState<string | null>(null);
  const [badgeQueue, setBadgeQueue] = useState<string[]>([]);
  const [milestoneToast, setMilestoneToast] = useState<{ label: string; count: number } | null>(null);
  const [cardMasteryToast, setCardMasteryToast] = useState<{ word: string; level: string; levelMastered: number; direction: "up" | "down" } | null>(null);
  const [jlptFilterToast, setJlptFilterToast] = useState<string | null>(null);
  const [toastAnimCount, setToastAnimCount] = useState(0);
  const [toastPhase, setToastPhase] = useState<"split" | "merged">("split");

  useEffect(() => {
    if (!cardMasteryToast) return;
    const target = cardMasteryToast.levelMastered;
    const isDown = cardMasteryToast.direction === "down";
    setToastPhase("split");
    setToastAnimCount(isDown ? target + 1 : Math.max(0, target - 1));
    const t = setTimeout(() => {
      setToastPhase("merged");
      setToastAnimCount(target);
    }, 650);
    return () => clearTimeout(t);
  }, [cardMasteryToast]);

  const goalFired = useRef(false);
  const streakRequestDay = useRef<string | null>(null);
  // A profile refresh begun before today's RPC must not roll back its result.
  const confirmedStreakDayRef = useRef<string | null>(null);
  const lastCreditedStreakDayRef = useRef<string | null>(null);
  // Which Asia/Singapore calendar day dailyProgress/goalFired currently apply to.
  // Needed because this component can stay mounted across a real midnight rollover —
  // a backgrounded tab/PWA doesn't necessarily remount, and without this, dailyProgress
  // just keeps counting up from wherever it was and never drops back to 0, so the
  // `=== DAILY_GOAL` check in handleScore could never fire again — permanently
  // freezing the streak at whatever it was the last time the page actually reloaded.
  const progressDayRef = useRef(goalDay);
  const progressAccountRef=useRef(user?.id??null);
  useEffect(()=>{
    if(progressAccountRef.current!==user?.id||progressDayRef.current!==goalDay){
      progressAccountRef.current=user?.id??null;progressDayRef.current=goalDay;
      goalFired.current=false;streakRequestDay.current=null;confirmedStreakDayRef.current=null;lastCreditedStreakDayRef.current=null;
    }
  },[user?.id,goalDay]);
  const maxComboRef = useRef(0); // all-time best consecutive-correct streak, from DB
  const hasInteracted = useRef(false); // suppresses autoplay on first mount (tab switch)
  const vocabScoreRef = useRef<number>(0);
  const vocabSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentCardRef = useRef<FlashcardData | null>(null);
  const jlptFilterInitialized = useRef(false);
  // Reflex Mode: when the current card became "live" for timing purposes (no
  // deadline — just a stopwatch start, read back on a Pass to measure recall speed).
  const reflexStartRef = useRef<number | null>(null);
  // The recall moment is flipping to check the answer, not the eventual swipe — time
  // spent reading the back (example sentence, te-form, etc.) before grading shouldn't
  // count as "recall time". Frozen once per card, the instant isFlipped goes true.
  // Stays null if the card is swiped without ever flipping (a valid, common move).
  const reflexFlipMsRef = useRef<number | null>(null);
  // Cards already attempted, persisted to localStorage via getGrammarFillCache (see
  // module scope above) — avoids re-fetching Jisho on every redraw, in every session,
  // of a word it simply has no usable data for.
  const grammarFillAttemptedRef = useRef<Set<string>>(getGrammarFillCache());
  // Shared by handleScore and handleAlreadyKnow — see the race-guard comment in
  // handleScore for why this exists.
  const lastGradeAtRef = useRef(0);

  // Animate recap stats from 0 when the modal opens
  useEffect(() => {
    if (!showRecap) return;
    const accuracy = sessionCards > 0 ? Math.round((sessionPass / sessionCards) * 100) : 0;
    const targets = [
      { target: sessionCards, set: setRecapAnimCards },
      { target: accuracy,     set: setRecapAnimAccuracy },
      { target: sessionNewMastered, set: setRecapAnimMastered },
    ];
    const timers = targets.map(({ target, set }, i) => {
      set(0);
      let current = 0;
      const step = Math.max(1, Math.ceil(target / 40));
      return setTimeout(() => {
        const id = setInterval(() => {
          current = Math.min(current + step, target);
          set(current);
          if (current >= target) clearInterval(id);
        }, 30);
      }, i * 120); // stagger each stat by 120ms
    });
    return () => timers.forEach(clearTimeout);
  }, [showRecap]); // eslint-disable-line react-hooks/exhaustive-deps

  const [showQuiz, setShowQuiz] = useState(false);
  const [showListeningQuiz, setShowListeningQuiz] = useState(false);
  useEffect(() => {
    if (active) return;
    setShowQuiz(false);
    setShowListeningQuiz(false);
    window.speechSynthesis?.cancel();
  }, [active]);
  const [isFlipped, setIsFlipped] = useState(false);
  const [audioPulse, setAudioPulse] = useState(0);
  const [autoPlayJp, setAutoPlayJp] = useState(true);
  const [autoPlayEn, setAutoPlayEn] = useState(false);
  const [sfxEnabled, setSfxEnabled] = useState(true);
  const [swipeOnly, setSwipeOnly] = useState(false);
  const [reflexMode, setReflexMode] = useState(false);
  // Do not expose old deck data after an account/deck switch, or interrupt the reflex stopwatch.
  const canOpenHistory = !!user?.id && !!defaultDeckId && active && !isMiniMode && !reflexMode &&
    completeDeckRef.current?.userId === user.id && completeDeckRef.current?.deckId === defaultDeckId;
  const showHistoryModal = canOpenHistory && historyOwner?.userId === user?.id && historyOwner?.deckId === defaultDeckId;
  function openHistoryModal() {
    if (!canOpenHistory || !user || !defaultDeckId) return;
    historyOpenRef.current = true;
    setHistoryOwner({ userId: user.id, deckId: defaultDeckId });
    setPeekCardId(null);
    setShowQuickMenu(false);
  }
  function closeHistoryModal() {
    historyOpenRef.current = false;
    setHistoryOwner(null);
    setPeekCardId(null);
    peekReturnRef.current = null;
    requestAnimationFrame(() => studyMainRef.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    if (historyOwner && !showHistoryModal) {
      historyOpenRef.current = false;
      setHistoryOwner(null);
      setPeekCardId(null);
      peekReturnRef.current = null;
    }
  }, [historyOwner, showHistoryModal]);
  useEffect(() => {
    if (!showHistoryModal) return;
    if (peekCardId) peekBackRef.current?.focus({ preventScroll: true });
    else if (peekReturnRef.current) {
      peekReturnRef.current.isConnected ? peekReturnRef.current.focus({ preventScroll: true }) : historyCloseRef.current?.focus();
      peekReturnRef.current = null;
    } else historyCloseRef.current?.focus({ preventScroll: true });
  }, [showHistoryModal, peekCardId]);
  const [showMiniFilters, setShowMiniFilters] = useState(false);
  const [showMobileInsights, setShowMobileInsights] = useState(false);
  useEffect(()=>{
    if(!active||!showMobileInsights||!user?.id)return;
    void refreshReturnRetention(true);
    const refresh=()=>{if(document.visibilityState==="visible"&&navigator.onLine)void refreshReturnRetention();};
    const timer=window.setInterval(refresh,STUDY_RETENTION_TTL_MS);
    document.addEventListener("visibilitychange",refresh);window.addEventListener("online",refresh);
    return()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh);window.removeEventListener("online",refresh);retentionReadGate.current.cancel(user.id);};
  },[active,showMobileInsights,user?.id,refreshReturnRetention]);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [showHints, setShowHints] = useState(false);
  const [swipeFeedback, setSwipeFeedback] = useState<{
    percent: number;
    isPass: boolean;
    // How long this Pass took under Reflex Mode, for a quick "⚡0.8s" readout —
    // undefined when Reflex Mode wasn't on or the grade was a Fail.
    reflexMs?: number;
  } | null>(null);
  // Empty array = "All" (no filter). Ordered by difficulty (N5 easiest → N1 hardest),
  // not insertion order, so the compact label/toast text always reads consistently.
  const [jlptFilters, setJlptFilters] = useState<("N5" | "N4" | "N3" | "N2" | "N1")[]>([]);
  const selectedJlptLevels = useMemo(
    () => (["N5", "N4", "N3", "N2", "N1"] as const).filter((l) => jlptFilters.includes(l)),
    [jlptFilters],
  );
  const jlptFilterKey = selectedJlptLevels.join(",");
  const jlptFilterLabel =
    selectedJlptLevels.length === 0
      ? undefined
      : selectedJlptLevels.length === 1
        ? selectedJlptLevels[0]
        : selectedJlptLevels.join("+");
  // Part-of-speech filter — lives in the same "By Level" breakdown sheet as the JLPT
  // filter above (narrows the same study pool) rather than its own top-level control.
  const [posFilters, setPosFilters] = useState<string[]>([]);
  const selectedPos = useMemo(
    () => FILTERABLE_PARTS_OF_SPEECH.filter((p) => posFilters.includes(p)),
    [posFilters],
  );
  const posFilterKey = selectedPos.join(",");
  const [cardTypeFilter, setCardTypeFilter] = useState<CardType | "all">("all");
  const [situationFilters, setSituationFilters] = useState<string[]>([]);
  const situationKey = situationFilters.join("|");
  const availableTags = useMemo(() => availableSituationTags(cards), [cards]);

  // "Trouble" filters — Leech (same cumulative <40% definition as the Cards page's
  // Struggling stat), Struggling Today (daily_struggles, 3+ fails today), Slow Reflex
  // (3+ Reflex Mode attempts). Mutually exclusive with N-level: combining "give me ALL
  // my leeches" with "...but only N3" usually just empties the pool, so picking one
  // clears and disables the other rather than silently returning nothing.
  const [statusFilters, setStatusFilters] = useState<("leech" | "strugglingToday" | "slowReflex")[]>([]);
  const statusFilterKey = statusFilters.join(",");
  const [strugglingSnapshot,setStrugglingSnapshot]=useState<{userId:string;day:string;ids:Set<string>}|null>(null);
  const struggleDay=sgActivityDay();
  const strugglingTodayIds=useMemo(()=>strugglingSnapshot&&strugglingSnapshot.userId===user?.id&&strugglingSnapshot.day===struggleDay?strugglingSnapshot.ids:new Set<string>(),[strugglingSnapshot,user?.id,struggleDay]);
  const leechIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of cards) {
      const jp = c.scores?.jp_to_en;
      const en = c.scores?.en_to_jp;
      const totalAttempts = (jp?.total ?? 0) + (en?.total ?? 0);
      const bestAccuracy = Math.max(jp?.percent ?? 0, en?.percent ?? 0);
      if (totalAttempts > 0 && bestAccuracy < 40) ids.add(c.id);
    }
    return ids;
  }, [cards]);
  const slowReflexIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of cards) {
      if ((c.reflex_attempts ?? 0) >= 3) ids.add(c.id);
    }
    return ids;
  }, [cards]);
  const [reviewWeek, setReviewWeek] = useState<number | null>(null);
  const [dateAnchor, setDateAnchor] = useState(() => Date.now());
  useEffect(() => {
    if (!active || reviewWeek === null) return;
    const refresh = () => setDateAnchor(Date.now());
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => window.clearInterval(timer);
  }, [active, reviewWeek]);
  const inStatusFilter = useCallback(
    (c: FlashcardData) => {
      if (!cardMatchesMetadata(c, cardTypeFilter, situationFilters)) return false;
      if (reviewWeek !== null) {
        const attempts = (c.scores?.jp_to_en?.total ?? 0) + (c.scores?.en_to_jp?.total ?? 0);
        if (reviewWeek === -1) {
          if (attempts > 0) return false;
        } else {
          const age = Math.max(dateAnchor, Date.now()) - Date.parse(c.last_reviewed_at ?? "");
          const week = 7 * 86400000;
          if (!attempts || !Number.isFinite(age) || !(age >= reviewWeek * week && age < (reviewWeek + 1) * week)) return false;
        }
      }
      if (statusFilters.length === 0) return true;
      return statusFilters.some((f) =>
        f === "leech" ? leechIds.has(c.id) : f === "strugglingToday" ? strugglingTodayIds.has(c.id) : slowReflexIds.has(c.id),
      );
    },
    [statusFilters, leechIds, strugglingTodayIds, slowReflexIds, reviewWeek, dateAnchor, cardTypeFilter, situationFilters],
  );
  // Picking a trouble filter overrides N-level (see comment above) — also resets the
  // toast used by both filter sections so the two don't talk over each other.
  const toggleStatusFilter = useCallback((f: "leech" | "strugglingToday" | "slowReflex") => {
    setJlptFilters([]);
    setStatusFilters((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]));
  }, []);
  // The reverse direction — picking an N-level directly while a trouble filter is
  // active clears it, same mutual-exclusivity rule from the other side.
  useEffect(() => {
    if (jlptFilters.length > 0 && statusFilters.length > 0) setStatusFilters([]);
  }, [jlptFilters, statusFilters.length]);
  const t = translations.en;

  // Pending referrals (tg_referrer) are processed app-wide by AccountSetupGuard now.

  const [environmentFailed, setEnvironmentFailed] = useState(false);
  const [environmentError, setEnvironmentError] = useState("");
  const [showJlptBreakdown, setShowJlptBreakdown] = useState(false);
  const [environmentAttempt, setEnvironmentAttempt] = useState(0);
  // A late startup profile response must not overwrite preferences refreshed
  // after entering Study or changed from the Cards tab.
  const prefsVersionRef = useRef(0);
  const [profileRefreshAttempt, setProfileRefreshAttempt] = useState(0);
  // Fast path: display last confirmed preferences while the server revalidates.
  // Keyed by account so a sign-in change cannot reuse another user's profile.
  useEffect(() => {
    if (!user?.id || !active) return;
    try {
      const raw = localStorage.getItem(`flashkado_study_profile_v1_${user.id}`);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        auto_play_jp?: boolean; auto_play_en?: boolean; sfx_enabled?: boolean;
        swipe_only?: boolean; has_onboarded?: boolean; full_name?: string | null;
        avatar_url?: string | null;
      };
      if (typeof saved.auto_play_jp === "boolean") setAutoPlayJp(saved.auto_play_jp);
      if (typeof saved.auto_play_en === "boolean") setAutoPlayEn(saved.auto_play_en);
      if (typeof saved.sfx_enabled === "boolean") setSfxEnabled(saved.sfx_enabled);
      if (typeof saved.swipe_only === "boolean") setSwipeOnly(saved.swipe_only);
      if (typeof saved.has_onboarded === "boolean") setHasOnboarded(saved.has_onboarded);
      if (saved.full_name !== undefined) setProfileName(saved.full_name ?? null);
      if (saved.avatar_url !== undefined) setProfileAvatar(saved.avatar_url ?? null);
      setPrefsLoaded(true);
    } catch { /* browser storage may be unavailable */ }
  }, [active, user?.id]);
  const profileRetryCountRef = useRef(0);
  const lastProfileRefreshRef = useRef(0);

  // --- 3. Profile & Deck Fetching (The "Waterfall" Start) ---
  useEffect(() => {
    if (!user) return;

    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      if (!cancelled) {
        setEnvironmentError("The default deck request timed out. Please retry.");
        setEnvironmentFailed(true);
      }
    }, 25000);
    setEnvironmentFailed(false);
    setEnvironmentError("");
    const fetchUserEnvironment = async () => {
      // Launch the essential deck query without waiting for optional metadata.
      const deckPromise = supabase.from("decks").select("id")
        .eq("user_id", user.id).eq("is_default", true)
        .abortSignal(controller.signal).maybeSingle();

      try {
        const deckRes = await deckPromise;
        if (cancelled || controller.signal.aborted || studyAccountRef.current!==user.id) return;
        if (deckRes.error) {
          console.error("Study default deck lookup failed:", deckRes.error);
          if (!defaultDeckId) {
            setEnvironmentError(`Deck lookup failed (${deckRes.error.code || "network"}). Please retry.`);
            setEnvironmentFailed(true);
          }
          return;
        }
        if (deckRes.data?.id) {
          deckOwnerRef.current=user.id;
          setDefaultDeckId(deckRes.data.id);
          setHasOnboarded(prev => prev === null ? true : prev);
          setEnvironmentFailed(false);
        } else if (!defaultDeckId) {
          setEnvironmentError("No default deck was found for this account.");
          setEnvironmentFailed(true);
        }
      } finally {
        clearTimeout(timer);
      }

      // Daily counters are display-only: fetch after the essential deck resolves.
      if (!cancelled && !controller.signal.aborted) {
        const sgToday = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
        void Promise.allSettled([
          supabase.from("user_review_counts").select("count")
            .eq("user_id", user.id).eq("study_date", sgToday)
            .abortSignal(controller.signal).maybeSingle()
            .then(({ data }) => { if (!cancelled && data) setReviewsToday(data.count); }),
          supabase.from("user_mastery_counts").select("count")
            .eq("user_id", user.id).eq("mastery_date", sgToday)
            .abortSignal(controller.signal).maybeSingle()
            .then(({ data }) => { if (!cancelled && data) setMasteredToday(data.count); }),
        ]);
      }
    };
    void fetchUserEnvironment().catch(err => {
      clearTimeout(timer);
      if (!cancelled && !controller.signal.aborted) {
        console.error("Profile/deck load failed:", err);
        setEnvironmentError(err instanceof Error ? err.message : "Unknown profile/deck error");
        setEnvironmentFailed(true);
      }
    });
    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [user?.id, environmentAttempt]);

  // Full Study profile loads independently of the deck. It retries on
  // transient failure and refreshes when Study regains focus or connectivity.
  // A timeout must never block previously downloaded cards or grading.
  useEffect(() => {
    if (!active || !user?.id) return;
    let cancelled = false;
    const profileController = new AbortController();
    const prefsVersionAtStart = prefsVersionRef.current;
    const profileTimer = setTimeout(() => profileController.abort(), 8000);
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const loadProfile = async () => {
      try {
        const profileRes = await supabase.from("profiles")
          .select("auto_play_jp,auto_play_en,sfx_enabled,swipe_only,reflex_mode,has_onboarded,full_name,avatar_url,referral_code,is_admin,blocked_words,vocab_score,last_review_date,streak_count,max_streak")
          .eq("id", user.id).abortSignal(profileController.signal).maybeSingle();
        if (cancelled) return;
        if (profileController.signal.aborted || profileRes.error || !profileRes.data) {
          if (profileRes.error && !profileController.signal.aborted) {
            console.error("Study profile refresh failed:", profileRes.error);
          }
          throw new Error(profileController.signal.aborted ? "Profile request timed out" : "Profile unavailable");
        }
        profileRetryCountRef.current = 0;
        // Store only small non-sensitive display preferences; never cache the
        // streak or score counters because they must remain server-authoritative.
        try {
          const p = profileRes.data;
          localStorage.setItem(`flashkado_study_profile_v1_${user.id}`, JSON.stringify({
            auto_play_jp: p.auto_play_jp, auto_play_en: p.auto_play_en,
            sfx_enabled: p.sfx_enabled, swipe_only: p.swipe_only,
            has_onboarded: p.has_onboarded,
            full_name: p.full_name, avatar_url: p.avatar_url,
          }));
        } catch { /* keep network result even when storage is full */ }
          if (profileRes.data) {
            const p = profileRes.data;
            if (prefsVersionAtStart === prefsVersionRef.current) {
              setAutoPlayJp(p.auto_play_jp ?? true);
              setAutoPlayEn(p.auto_play_en ?? false);
              setSfxEnabled(p.sfx_enabled ?? true);
              setSwipeOnly(p.swipe_only ?? false);
            }
            // Preserve this device's explicit Reflex Mode preference.
            {
              let localReflex: string | null = null;
              try { localReflex = user?.id ? localStorage.getItem(reflexModeKey(user.id)) : null; } catch {}
              setReflexMode(localReflex !== null ? localReflex === "true" : (p.reflex_mode ?? false));
            }
            setPrefsLoaded(true);
            setHasOnboarded(p.has_onboarded);
            setProfileName(p.full_name);
            setProfileAvatar(p.avatar_url ?? null);
            setReferralCode(p.referral_code ?? null);
            setIsAdmin(p.is_admin ?? false);
            setBlocklist(p.blocked_words || []);
            if (p.vocab_score != null) vocabScoreRef.current = p.vocab_score;
    
            // 1. Progress check — last_review_date is now always an Asia/Singapore
            // calendar date (set by the update_streak RPC), so compare against that same
            // timezone rather than the device's own, or this can silently mismatch too.
            const todaySg = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
            if (confirmedStreakDayRef.current !== todaySg) {
              lastCreditedStreakDayRef.current = p.last_review_date ?? null;
            }
            if (p.last_review_date === todaySg) {
              // A server-confirmed streak isn't proof that the recap appeared on
              // this device. If the RPC completed after a navigation, show it on
              // the next Pass unless the local recap was actually displayed.
              try {
                goalFired.current = localStorage.getItem(`flashkado_goal_recap_seen_${user?.id}_${todaySg}`) === "1";
              } catch { /* Storage may be unavailable. */ }
              streakRequestDay.current = todaySg; // server has already recorded today's streak
            }
    
            // 2. SAFE STREAK DISPLAY (No Auto-Reset)
            // We simply show whatever is in the DB.
            // We don't call .update() here anymore.
            if (confirmedStreakDayRef.current !== todaySg) {
              setStreak(p.streak_count || 0);
            }
            if(p.last_review_date===todaySg)confirmedStreakDayRef.current=todaySg;
            maxComboRef.current = Math.max(maxComboRef.current, p.max_streak || 0);
            // Repair verified missed days using saved review events. The SQL migration
            // may not be deployed yet; in that case keep the existing streak as-is.
            void reconcileStreakCached(user.id,false,p.streak_count??0).then(reconciled => {
              if (!cancelled && studyAccountRef.current===user.id &&
                  confirmedStreakDayRef.current !== todaySg) {
                setStreak(reconciled);
              }
            }).catch(()=>{});
    
            // Hint Logic
            let firstTimerHint = false;
            try { firstTimerHint = localStorage.getItem("show_first_timer_hint") === "true"; } catch {}
            if (!p.has_onboarded || firstTimerHint) setShowHints(true);
    
          }
    
    
      } catch (error) {
        if (cancelled) return;
        console.warn("Study profile will retry:", error);
        if (profileRetryCountRef.current < 2 && navigator.onLine) {
          profileRetryCountRef.current += 1;
          retryTimer = setTimeout(() => {
            if (!cancelled) setProfileRefreshAttempt(n => n + 1);
          }, 1200 * profileRetryCountRef.current);
        }
      } finally {
        clearTimeout(profileTimer);
        if (!cancelled) setPrefsLoaded(true);
      }
    };
    void loadProfile();
    return () => {
      cancelled = true;
      clearTimeout(profileTimer);
      if (retryTimer) clearTimeout(retryTimer);
      profileController.abort();
    };
  }, [active, user?.id, profileRefreshAttempt]);

  // If profile data was lost or another tab/device saved newer settings,
  // refresh on returning to Study, focusing this window, or reconnecting.
  useEffect(() => {
    if (!active || !user?.id) return;
    const refresh = () => {
      if (!navigator.onLine || document.visibilityState !== "visible") return;
      if (Date.now() - lastProfileRefreshRef.current < 1500) return;
      lastProfileRefreshRef.current = Date.now();
      profileRetryCountRef.current = 0;
      setProfileRefreshAttempt(n => n + 1);
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, user?.id]);

  // Apply saved Study preferences immediately when Cards changes them.
  // The full profile is refreshed by the independent effect above.
  useEffect(() => {
    if (!user?.id) return;
    const apply = (column: string, value: boolean) => {
      if (column === "auto_play_jp") setAutoPlayJp(value);
      if (column === "auto_play_en") setAutoPlayEn(value);
      if (column === "sfx_enabled") setSfxEnabled(value);
      if (column === "swipe_only") setSwipeOnly(value);
    };
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string; column: string; value: boolean }>).detail;
      if (!detail || detail.userId !== user.id) return;
      ++prefsVersionRef.current;
      apply(detail.column, detail.value);
      setPrefsLoaded(true);
    };
    window.addEventListener("flashkado:study-preference", onChanged);
    // The independent full-profile loader above now refreshes all fields.
    // Keep this listener solely for immediate in-app preference changes.
    return () => {
      window.removeEventListener("flashkado:study-preference", onChanged);
    };
  }, [active, user?.id]);

  // Retry an initial environment failure when connectivity returns or the PWA
  // resumes. No polling or repeated requests while the page is in the foreground.
  useEffect(() => {
    if (!active || !environmentFailed || !user) return;
    const retry = () => {
      if (navigator.onLine) setEnvironmentAttempt(n => n + 1);
    };
    const retryWhenVisible = () => {
      if (document.visibilityState === "visible") retry();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retryWhenVisible);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retryWhenVisible);
    };
  }, [active, environmentFailed, user?.id]);

  // Only active Study needs this exact daily filter. Bursts of recorded misses
  // coalesce; a successful mutation invalidates the account+Singapore day key.
  useEffect(()=>{
    if(!user?.id||!active)return;
    const id=user.id;let cancelled=false;
    const fetchIds=()=>{
      if(cancelled||!activeRef.current||studyAccountRef.current!==id||!navigator.onLine||document.visibilityState!=="visible")return;
      const day=sgActivityDay();
      void readWeakIds(id,day).then(ids=>{
        if(!cancelled&&activeRef.current&&studyAccountRef.current===id&&day===sgActivityDay())setStrugglingSnapshot({userId:id,day,ids:new Set(ids)});
      }).catch(error=>{if(!cancelled)console.warn("Struggling IDs unavailable:",error);});
    };
    const burst=createMutationCoalescer(fetchIds);
    const onMutation=(event:Event)=>{const detail=(event as CustomEvent<{userId:string;day:string}>).detail;if(detail?.userId===id&&detail.day===sgActivityDay())burst.schedule();};
    fetchIds();window.addEventListener("focus",fetchIds);window.addEventListener("online",fetchIds);window.addEventListener(WEAK_WORDS_UPDATED,onMutation);document.addEventListener("visibilitychange",fetchIds);
    return()=>{cancelled=true;burst.cancel();window.removeEventListener("focus",fetchIds);window.removeEventListener("online",fetchIds);window.removeEventListener(WEAK_WORDS_UPDATED,onMutation);document.removeEventListener("visibilitychange",fetchIds);};
  },[user?.id,active,struggleDay]);

  // Keeps isOnline in sync with the browser's own connectivity signal, and seeds
  // pendingSyncCount from whatever's already queued (e.g. from a previous offline
  // session that was closed before it could sync).
  useEffect(() => {
    if (!user) return;
    setPendingSyncCount(readScoreQueue(user.id).length + readReviewQueue(user.id).length);

    const runFlush = async () => {
      recentReviewCache.current.observeQueued(user.id,readReviewQueue(user.id));
      const [scores, reviews] = await Promise.all([
        flushScoreQueue(user.id,()=>scoreMountedRef.current&&studyAccountRef.current===user.id),
        flushReviewQueue(user.id),
      ]);
      if(reviews.flushed>0)markRetentionDirty(user.id);
      if(scores.flushed>0){invalidateBadges(user.id);
        invalidateDeckForAccount(user.id);
        if(activeRef.current&&studyAccountRef.current===user.id)refreshDeckRef.current();
      }
      if(studyAccountRef.current!==user.id)return;
      setPendingSyncCount(scores.remaining + reviews.remaining);
      refreshGoalLocal(user.id);
      if (scores.flushed + reviews.flushed > 0) {
        setJustSyncedCount(scores.flushed + reviews.flushed);
        setTimeout(() => setJustSyncedCount(null), 2200);
      }
    };
    const handleOnline = () => { setIsOnline(true); runFlush(); };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    // Coming back to a backgrounded/reopened PWA is the common "was I offline while
    // this was closed?" moment, same reasoning as the service worker's own
    // visibilitychange update check — the 'online' event alone only fires on an
    // actual connectivity transition, not on reopening after one already happened.
    const handleVisible = () => { if (document.visibilityState === "visible" && navigator.onLine) runFlush(); };
    document.addEventListener("visibilitychange", handleVisible);
    if (navigator.onLine) runFlush();
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [user?.id,markRetentionDirty,refreshGoalLocal]);

  // --- 4. Card Fetching (Triggers when Deck is ready) ---
  function invalidateDeckForAccount(userId:string){
    const currentScope=deckScopeRef.current;
    if(studyAccountRef.current===userId&&currentScope){
      if(_studyDeckFresh?.scope===currentScope)_studyDeckFresh=null;
      deckReadGate.current.invalidate(currentScope,true);
    }
  }
  function beginGradeWrite(scope:string,payload:StudyScorePayload){
    const ticket=_studyScoreFence.begin(scope,payload);
    // Abort any background read that may have observed the old score. A
    // normal successful grade patches our complete local deck; do not expire
    // its content TTL or re-fetch the entire deck unless a read was already due.
    if(deckReadGate.current.cancel(scope))_studyScoreFence.deferIfPending(scope,true);
    invalidateCardsTabSnapshot(payload.user_id);
    const canSend=()=>scoreMountedRef.current&&studyAccountRef.current===payload.user_id;
    void upsertScoreOrQueue(payload.user_id,payload,canSend).then(result=>{
      if(!result.queued)invalidateBadges(payload.user_id);
      if(canSend())setPendingSyncCount(readScoreQueue(payload.user_id).length+readReviewQueue(payload.user_id).length);
    }).catch(error=>console.warn("Score write remains unverified:",error)).finally(()=>{
      const deferred=_studyScoreFence.settle(ticket);
      if(deferred.refresh){
        if(_studyDeckFresh?.scope===scope)_studyDeckFresh=null;
        if(canSend()&&deckScopeRef.current===scope&&activeRef.current)refreshDeckRef.current(deferred.force);
      }
    });
  }
  const fetchInitialData = useCallback(async (force=false) => {
    if(user&&deckOwnerRef.current!==user.id&&defaultDeckId)return;
    if (!user || !defaultDeckId) {
      setDataLoading(false);
      // A genuinely deckless-but-onboarded account (deck creation failed during
      // onboarding — see OnboardingModal's skipToManual) used to get stuck here
      // forever: hasLoadedOnce never became true, and the page gates its entire
      // render behind it, so the user saw an infinite "Loading deck" screen with
      // no way out. hasOnboarded only resolves to a real true/false once the
      // profile fetch completes (it starts null) — only mark the load "done" once
      // we actually know this isn't just "still waiting on that fetch".
      if (hasOnboarded === true) setHasLoadedOnce(true);
      return;
    }
    const userId=user.id,scope=studyDeckScope(userId,defaultDeckId),gate=deckReadGate.current;
    if(deckScopeRef.current!==scope||!activeRef.current)return;
    const marker=readStudyDeckMarker(userId);
    if(lastMarker.current.userId!==userId||lastMarker.current.value!==marker){
      gate.invalidate(scope,true);lastMarker.current={userId,value:marker};
    }
    const hasCompleteDeck = completeDeckRef.current?.userId === userId && completeDeckRef.current?.deckId === defaultDeckId;
    if(!navigator.onLine&&hasCompleteDeck)return;
    // Route remounts reuse the exact in-memory deck within the freshness window.
    if(!force&&hasCompleteDeck&&studyDeckSnapshotFresh(_studyDeckFresh,scope,marker))return;
    if(_studyScoreFence.deferIfPending(scope,force))return;
    const ticket=gate.begin(scope,STUDY_DECK_TTL_MS,force);
    if(!ticket)return;
    const signal=ticket.controller.signal;
    const stillLive=()=>gate.isCurrent(ticket)&&deckScopeRef.current===scope&&studyAccountRef.current===userId&&activeRef.current;
    let success=false;
    setDeckLoadError(false);
    if (!hasCompleteDeck) {
      partialDeckLoadingRef.current = true;
      setHasLoadedOnce(false);
      setDataLoading(true);
    }

    // Offline-safe: genuinely losing the network mid-request (not just a Postgrest-
    // level error, which the existing `if (!error && data)` check below already
    // handles by leaving cached cards in place) can throw instead of resolving to
    // {error}. Without this, that throw would skip the setDataLoading(false)/
    // setHasLoadedOnce(true) at the end and leave the page spinning forever — the
    // exact "offline" moment this needs to degrade gracefully for, not break on.
    try {
    // Cards with an unresolved report are excluded below — the example sentence is
    // generated once and stored on the shared master_cards row (not regenerated per
    // view), so a flagged bad sentence would otherwise keep reaching every learner
    // who studies that word until an admin happens to check the report queue. Goes
    // through a security definer RPC, not a direct card_reports select — that table's
    // other columns (reporter identity, suggested-correction text) are admin-only,
    // and this is the narrow carve-out that exposes just the card_id a regular user
    // needs for suppression to work, nothing else.
    //
    // This RPC and the card pages below are all independent reads — the RPC doesn't
    // gate the card fetch, it only filters the result afterward — so firing them
    // together instead of awaiting the RPC first cuts a full sequential round trip
    // off the slowest part of Study's initial load.
    const PAGE_SIZE = 1000;
    const fetchPage = async (from:number,size:number)=>{
      const result=await withStudyReadTimeout(signal,20000,pageSignal=>supabase
        .from("master_cards")
        .select(
          `
          *,
          deck_cards!inner (deck_id, added_at),
          user_scores (scores_json, is_priority, prioritized_at, updated_at, reflex_time_total_ms, reflex_attempts)
        `,
        )
        .eq("deck_cards.deck_id", defaultDeckId)
        .eq("user_scores.user_id", userId)
        .order("id", { ascending: true })
        .range(from, from + size - 1).abortSignal(pageSignal));
      if(result.error)throw result.error;
      return result.data??[];
    };
    const [allData, flaggedRes] = await Promise.all([
      readStudyPages(fetchPage,signal,stillLive,PAGE_SIZE),
      withStudyReadTimeout(signal,20000,flagSignal=>supabase.rpc("get_pending_flagged_card_ids").abortSignal(flagSignal)),
    ]);
    assertStudyReadCurrent(signal,stillLive);
    if (flaggedRes.error) throw flaggedRes.error;
    const flaggedCardIds = new Set((flaggedRes.data ?? []).map((r: { card_id: string }) => r.card_id));
    const flatten = (rows: any[]) => {
      const pendingByCard = new Map(
        (user ? readScoreQueue(user.id) : []).map((entry) => [entry.payload.card_id, entry.payload]),
      );
      return rows.filter((card) => !flaggedCardIds.has(card.id)).map((card: any) => {
        const serverRow=card.user_scores?.[0];
        const server=serverRow?{user_id:userId,card_id:card.id,scores_json:serverRow.scores_json,updated_at:serverRow.updated_at??"",
          reflex_time_total_ms:serverRow.reflex_time_total_ms,reflex_attempts:serverRow.reflex_attempts}:undefined;
        const pending=_studyScoreFence.resolve(scope,card.id,server,pendingByCard.get(card.id));
        return {
          ...card,
          added_to_deck_at: card.deck_cards?.[0]?.added_at ?? null,
          scores: pending?.scores_json ?? card.user_scores?.[0]?.scores_json ?? {
            jp_to_en: { pass: 0, fail: 0, total: 0, percent: 0 },
            en_to_jp: { pass: 0, fail: 0, total: 0, percent: 0 },
          },
          is_priority: card.user_scores?.[0]?.is_priority || false,
          prioritized_at: card.user_scores?.[0]?.prioritized_at || null,
          last_reviewed_at: pending?.updated_at ?? card.user_scores?.[0]?.updated_at ?? null,
          reflex_time_total_ms: pending?.reflex_time_total_ms ?? card.user_scores?.[0]?.reflex_time_total_ms ?? 0,
          reflex_attempts: pending?.reflex_attempts ?? card.user_scores?.[0]?.reflex_attempts ?? 0,
        };
      });
    };
    assertStudyReadCurrent(signal,stillLive);
    {
      const flattened = flatten(allData);
      completeDeckRef.current = { userId: user.id, deckId: defaultDeckId };
      partialDeckLoadingRef.current = false;
      setHasLoadedOnce(true);
      setCurrentCard(prev => flattened.find(card => card.id === prev?.id) ?? null);
      _studyCache = { userId: user.id, cards: flattened, deckId: defaultDeckId, currentCard: null };
      persistStudyCards(user.id, defaultDeckId, flattened);
      setCards(flattened);
      if (flattened.length > 0) {
        // ✅ FIX: Only pick a new card if we don't already have one on screen.
        // This prevents the card from "jumping" when you return to the tab.
        setCurrentCard((prev) => {
          if (prev) {
            // Same card stays on screen (no jump), but refresh it from the just-fetched
            // server data — otherwise a stale cached snapshot (e.g. restored from
            // _studyCache with 0 attempts) lingers forever and the Already-Know button
            // keeps thinking an already-studied word is brand new.
            const fresh = flattened.find((c) => c.id === prev.id);
            return fresh ?? getNextPriorityCard(flattened, "jp");
          }
          return getNextPriorityCard(flattened, "jp");
        });
        _studyCache = { userId: user.id, cards: flattened, deckId: defaultDeckId, currentCard: currentCardRef.current };
      }
      _studyDeckFresh={scope,marker,fetchedAt:Date.now()};
      success=true;
    }
    } catch (e) {
      // Offline or a dropped connection mid-request — leave whatever cards are
      // already on screen (cache-restored or from a prior successful fetch) exactly
      // as they are rather than erroring out.
      if (!stillLive()) return;
      console.error("fetchInitialData failed:", e);
      setDeckLoadError(true);
    } finally {
      if(stillLive()){
        gate.finish(ticket,success);
        setDataLoading(false);
      }else gate.finish(ticket,false);
    }
  }, [user?.id, defaultDeckId, hasOnboarded]);
  refreshDeckRef.current=(force=false)=>void fetchInitialData(force);

  useEffect(() => {
    if (!active) return;
    void fetchInitialData();
    const scope=deckScopeRef.current;
    return () => { if(scope)deckReadGate.current.cancel(scope); };
  }, [fetchInitialData, active]);

  // Pick up newly added/edited cards (new words, an admin correction, another
  // device's edit) whenever the connection comes back — the queue-flush effect
  // above only pushes THIS device's own queued scores, it never re-pulls the
  // deck itself, so without this, new data only ever arrived incidentally
  // (whenever the Supabase auth token happened to refresh). Silent either way:
  // fetchInitialData only shows a spinner when there are no cards on screen
  // yet, so this never interrupts an active review session.
  useEffect(() => {
    if (!active) return;
    const handleOnline = () => void fetchInitialData();
    const handleVisible = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void fetchInitialData();
    };
    const onMutation=(event:Event)=>{
      if(user?.id&&(event as CustomEvent<{userId:string}>).detail?.userId===user.id){
        // The in-memory event is authoritative even when localStorage is unavailable.
        invalidateDeckForAccount(user.id);void fetchInitialData(true);
      }
    };
    const onStorage=(event:StorageEvent)=>{
      if(user?.id&&event.key===studyDeckMarkerKey(user.id)){invalidateDeckForAccount(user.id);void fetchInitialData(true);}
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("focus",handleVisible);
    window.addEventListener(STUDY_DECK_MUTATION_EVENT,onMutation);
    window.addEventListener("storage",onStorage);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus",handleVisible);
      window.removeEventListener(STUDY_DECK_MUTATION_EVENT,onMutation);
      window.removeEventListener("storage",onStorage);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [fetchInitialData, active,user?.id]);

  // When auth resolves, restore cached currentCard before fetchInitialData can pick a new one.
  useEffect(() => {
    if (!user) return;
    const c = getStudyCache(user.id);
    if (c?.currentCard && !currentCardRef.current) {
      const restored=overlayLocalScore(c.currentCard,c.deckId?studyDeckScope(user.id,c.deckId):null);
      setCurrentCard(restored);
      currentCardRef.current = restored;
    }
  }, [user]);

  // Keep _studyCache.currentCard, currentCardRef, and the small localStorage entry in
  // sync on every change — cheap, so this can run on every single card reviewed.
  useEffect(() => {
    if (currentCard && renderedDeckOwner===user?.id) {
      currentCardRef.current = currentCard;
    }
    if (_studyCache && _studyCache.userId === user?.id && currentCard && renderedDeckOwner===user?.id) {
      _studyCache.currentCard = currentCard;
    }
    if (user?.id && currentCard && renderedDeckOwner===user.id) {
      persistStudyCurrentCard(user.id, currentCard);
    }
  }, [currentCard, user?.id]);

  // Keep module-level cache in sync so re-mounting the component skips the loading
  // spinner, and persist the same thing to localStorage so a cold app restart does
  // too — kept out of the effect above since `cards` (unlike currentCard) is the
  // whole deck and only actually changes on a fresh fetch or a card edit, not on
  // every card reviewed.
  useEffect(() => {
    if (user?.id && renderedDeckOwner===user.id && cards.length > 0 && !partialDeckLoadingRef.current && completeDeckRef.current?.userId === user.id && completeDeckRef.current?.deckId === defaultDeckId) {
      _studyCache = { userId: user.id, cards, deckId: defaultDeckId, currentCard };
      persistStudyCards(user.id, defaultDeckId, cards);
    }
    // currentCard deliberately omitted — see the comment above: this effect should
    // only re-run when the deck itself changes, not on every card reviewed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, cards, defaultDeckId]);

  // --- 6. Interaction Handlers ---
  // Date math lives server-side (update_streak RPC) now, not here — computing
  // "today"/"yesterday" from the calling device's own clock meant switching devices
  // (different timezone/locale/clock) could make last_review_date look like it
  // matched neither, silently resetting the streak. The RPC uses one fixed timezone
  // (Asia/Singapore, same as the rest of the app's daily resets) no matter who calls it.
  const updateStreak = async () => {
    if (!user) return;
    // A grade is queued before sending; wait for the actual review events to
    // persist before asking the server to award the ten-Pass daily streak.
    // If an existing flush was already running when this grade was added, run
    // again to pick up anything appended mid-flush.
    // A single existing flush may already be uploading the earlier grades.
    // Retry a newly appended batch rather than reconciling before the tenth
    // review reaches Supabase. The UI still waits for server confirmation.
    let pending = await flushReviewQueue(user.id);
    if(pending.flushed>0)markRetentionDirty(user.id);
    for (let attempt = 0; attempt < 2 && pending.remaining > 0; attempt++) {
      pending = await flushReviewQueue(user.id);
      if(pending.flushed>0)markRetentionDirty(user.id);
    }
    if(studyAccountRef.current!==user.id)return;
    refreshGoalLocal(user.id);
    if (pending.remaining > 0) {
      console.warn("Daily streak pending review-event synchronization.");
      return;
    }
    const { data, error } = await supabase.rpc("update_streak", { target_user_id: user.id })
      .abortSignal(AbortSignal.timeout(10000));
    if (error) { console.error("Error updating streak:", error); return; }
    const newStreak = data as number;
    if(studyAccountRef.current!==user.id)return;
    confirmedStreakDayRef.current = singaporeDay();
    lastCreditedStreakDayRef.current = singaporeDay();
    setStreak(newStreak);
    setPreviewStreak(null);
    // Goal-met is the natural celebratory moment for a streak/mastery badge check —
    // see also Dashboard.tsx's on-load check, which catches badges (mastery, JLPT,
    // friends) that don't require hitting today's goal at all.
    invalidateStreak(user.id);
    void checkBadgesCached(user.id,true).then(()=>{
      if(studyAccountRef.current!==user.id||!activeRef.current)return;
      const keys=takeAwardedBadges(user.id);
      if (keys.length > 0) setBadgeQueue((prev) => [...prev, ...keys]);
      for (const key of keys) {
        const level = JLPT_BADGE_LEVELS[key];
        if (level) enqueueExtra({ kind: "jlpt", level }, key);
      }
    }).catch(error=>console.error("Error checking badges:",error));
    return newStreak;
  };

  const incrementStudyCount = async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;

    // Calls the Postgres function we just created
    const { error } = await supabase.rpc("increment_daily_review", {
      target_user_id: user?.id,
    });

    if (error) console.error("Error incrementing daily count:", error);
  };
  const handleScore = useCallback(
    async (isPass: boolean) => {
      if (!currentCard || !user || historyOpenRef.current || !deckScopeRef.current || studyAccountRef.current!==user.id) return;
      const scoreScope=deckScopeRef.current;
      // Race guard against any double-fire of a grade for the same card within
      // milliseconds (e.g. a double-tap or a stray duplicate event) — a short
      // self-resetting window rather than a lock that could stick if some future
      // early-return were added.
      const now = Date.now();
      if (now - lastGradeAtRef.current < 400) return;
      lastGradeAtRef.current = now;
      hasInteracted.current = true;

      // Dismiss the swipe-tutorial overlay on the first graded card, regardless of
      // whether it was graded by swipe, button, or keyboard shortcut.
      if (showHints) {
        setShowHints(false);
        try{localStorage.removeItem("show_first_timer_hint");}catch{}
      }

      // Log today's miss — separate from the cumulative scores_json, so "what did I
      // get wrong today" survives independently of all-time accuracy. Fire-and-forget,
      // same pattern as mastery counts.
      if (!isPass) {
        supabase.rpc("record_daily_struggle", { target_user_id: user.id, target_card_id: currentCard.id })
          .then(({ error }) => {
            if (error) { console.error("Error recording daily struggle:", error); return; }
            signalWeakWordsMutation(user.id);
          });
        // Separate call, not a param on record_daily_struggle — keeps that function's
        // signature untouched. Purely informational tag; doesn't affect fail_count.
        if (reflexMode) {
          supabase.rpc("bump_reflex_struggle", { target_user_id: user.id, target_card_id: currentCard.id })
            .then(({ error }) => { if (error) console.error("Error bumping reflex struggle:", error); else signalWeakWordsMutation(user.id); });
        }
      }

      // 1. Calculate Score Updates
      const mode = language === "jp" ? "jp_to_en" : "en_to_jp";
      const latestLocalScore=_studyScoreFence.latest(scoreScope,currentCard.id);
      const s = (latestLocalScore?.scores_json as FlashcardData["scores"]|undefined) ?? currentCard.scores ?? {
        jp_to_en: { pass: 0, fail: 0, total: 0, percent: 0 },
        en_to_jp: { pass: 0, fail: 0, total: 0, percent: 0 },
      };

      // Ensure the specific mode stats exist (This is the NaN preventer)
      const stats = s[mode] || { pass: 0, fail: 0, total: 0, percent: 0 };

      const nextPass = isPass ? (stats.pass || 0) + 1 : stats.pass || 0;
      const nextTotal = (stats.total || 0) + 1;

      // Final check to ensure we aren't dividing by zero (though total + 1 prevents this)
      const nextPercent = Math.round((nextPass / nextTotal) * 100);

      const updatedStats = {
        ...stats,
        pass: nextPass,
        fail: !isPass ? (stats.fail || 0) + 1 : (stats.fail || 0),
        total: nextTotal,
        percent: nextPercent,
      };

      const newScores = { ...s, [mode]: updatedStats };

      // Reflex time — only a Pass is a "how long did recall take" data point; a Fail
      // isn't (you didn't recall it). Prefers the time frozen at flip (the actual
      // recall moment) over the live elapsed time, so lingering on the back face
      // before grading doesn't inflate it; falls back to live elapsed only when the
      // card was swiped without ever flipping. Unbounded — Reflex Mode no longer
      // enforces a deadline, it just measures. Never touches scores_json/mastery.
      const reflexElapsedMs =
        reflexMode && isPass && reflexStartRef.current != null
          ? reflexFlipMsRef.current ?? Math.max(0, Date.now() - reflexStartRef.current)
          : null;

      // 2. Trigger UI Feedback (Floating Percentage)
      setSwipeFeedback({ percent: nextPercent, isPass, reflexMs: reflexElapsedMs ?? undefined });
      setTimeout(() => setSwipeFeedback(null), 800);

      // 3. Update Session Logic
      const newSessionStreak = isPass ? sessionStreak + 1 : 0;
      setSessionStreak(newSessionStreak);
      incrementStudyCount();
      setReviewsToday((prev) => prev + 1);
      if (reviewsToday < REVIEW_TARGET && reviewsToday + 1 >= REVIEW_TARGET) {
        enqueueExtra({ kind: "reviewed", count: REVIEW_TARGET }, `reviewed_${singaporeDay()}`);
      }
      // Every grade is an immutable, idempotent event. Save it locally before
      // any network request, then send with an event UUID and original timestamp.
      // Failed writes survive PWA restarts and are retried on reconnect/focus.
      const reviewSaved = enqueueReview(user.id, currentCard.id, mode, isPass);
      if (!reviewSaved && !reviewStorageWarningShownRef.current) {
        reviewStorageWarningShownRef.current = true;
        showAlert("Review history could not be saved to device storage. Free some browser storage and keep this tab open; streak syncing may be incomplete.", { title: "Study sync warning" });
      }
      // Read the exact durable event IDs before the unchanged flush can ACK
      // and remove them. Do not invent an ID if local persistence failed.
      const reviewScope:HistoryScope={account:user.id,cardId:currentCard.id,direction:mode};
      recentReviewCache.current.observeQueued(user.id,readReviewQueue(user.id).filter(v=>v?.cardId===currentCard.id&&v?.direction===mode));
      const recent=recentReviewCache.current.peek(reviewScope);
      if(recent&&historyScopeCurrent(reviewScope))setRecentCardReviews({...reviewScope,...recent});
      void flushReviewQueue(user.id).then(({ remaining,flushed }) => {
        if(flushed>0)markRetentionDirty(user.id);
        if(studyAccountRef.current===user.id){setPendingSyncCount(readScoreQueue(user.id).length + remaining);refreshGoalLocal(user.id);}
      }).catch(error => console.warn("Review retry queued:", error));

      // Session stats
      setSessionCards((prev) => prev + 1);
      if (isPass) setSessionPass((prev) => prev + 1);

      // Combo milestone toast
      if (isPass && [5, 10, 20].includes(newSessionStreak)) {
        setComboToast(`🔥 ${newSessionStreak} in a row!`);
        navigator.vibrate?.([60, 30, 80, 30, 100]);
        setTimeout(() => setComboToast(null), 3000);
      }

      // Only raise the all-time best. The profile fetch runs asynchronously:
      // before it resolves maxComboRef may still be zero, so comparing against
      // it alone can overwrite a larger best with today's first 1–2 passes.
      // The database condition is atomic and protects against stale/out-of-order
      // writes from other tabs or devices as well.
      if (isPass && newSessionStreak > maxComboRef.current) {
        maxComboRef.current = newSessionStreak;
        supabase
          .from("profiles")
          .update({ max_streak: newSessionStreak })
          .eq("id", user.id)
          .lt("max_streak", newSessionStreak)
          .then(({ error }) => { if (error) console.error("Error updating max streak:", error.message); });
      }

      const reflexPatch =
        reflexElapsedMs != null
          ? {
              reflex_time_total_ms: (latestLocalScore?.reflex_time_total_ms ?? currentCard.reflex_time_total_ms ?? 0) + reflexElapsedMs,
              reflex_attempts: (latestLocalScore?.reflex_attempts ?? currentCard.reflex_attempts ?? 0) + 1,
            }
          : null;

      const scoreTimestamp=new Date().toISOString();
      beginGradeWrite(scoreScope,{user_id:user.id,card_id:currentCard.id,scores_json:newScores,updated_at:scoreTimestamp,...(reflexPatch??{})});

      // 5b. Update local card scores and recompute mastery from full deck
      {
        const updatedCards = cards.map((c) =>
          c.id === currentCard.id ? { ...c, scores: newScores, last_reviewed_at: scoreTimestamp, ...(reflexPatch ?? {}) } : c
        );
        setCards(updatedCards);
        const modeKey = language === "jp" ? "jp_to_en" : "en_to_jp";
        const accuracies = updatedCards.map((c) => c.scores?.[modeKey]?.percent ?? 0);
        const newVocabScore = vocabMastery(accuracies, updatedCards.length);
        vocabScoreRef.current = newVocabScore;
        if (vocabSaveTimerRef.current) clearTimeout(vocabSaveTimerRef.current);
        vocabSaveTimerRef.current = setTimeout(() => {
          supabase.from("profiles").update({ vocab_score: newVocabScore }).eq("id", user?.id);
        }, 2000);
      }

      // 6. Progress & Daily Goal
      if (isPass) {
        // Detect a real midnight rollover that happened while this tab stayed open
        // (see progressDayRef's comment) — reset local daily-goal tracking before
        // counting this pass, or today's first pass could never trigger the
        // goal-met/streak check at all.
        const todaySg = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
        const dayRolled = todaySg !== progressDayRef.current || progressAccountRef.current!==user.id;
        if (dayRolled) {
          progressDayRef.current = todaySg;
          progressAccountRef.current=user.id;
          goalFired.current = false;streakRequestDay.current=null;confirmedStreakDayRef.current=null;
        }
        const prog = refreshGoalLocal(user.id).count;
        // >= rather than === — if prog ever overshoots exactly DAILY_GOAL (a rapid
        // double-grade race reading stale state, or dailyProgress already past it
        // from some prior desync), an exact-match check would never fire again for
        // the rest of the day, leaving the streak stuck.
        if (prog >= DAILY_GOAL && !goalFired.current) {
          // The recap is a client-side celebration of 10 Pass grades. Never
          // wait for a streak RPC, and never replay it after reopening the PWA.
          const recapKey = `flashkado_goal_recap_seen_${user.id}_${todaySg}`;
          let alreadyShown = false;
          try { alreadyShown = localStorage.getItem(recapKey) === "1"; } catch {}
          goalFired.current = true;
          if (!alreadyShown) {
            try { localStorage.setItem(recapKey, "1"); } catch {}
            setGoalStreak(0);
            // Preview the expected outcome immediately. Continue a streak only
            // when the last confirmed study day was yesterday; otherwise begin
            // at Day 1. This is an estimate until queued reviews are verified.
            const yesterday = new Date(`${todaySg}T12:00:00+08:00`);
            yesterday.setUTCDate(yesterday.getUTCDate() - 1);
            const yesterdaySg = yesterday.toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
            const lastDay = lastCreditedStreakDayRef.current;
            const continues = lastDay === yesterdaySg && streak > 0;
            setPreviewStreak(lastDay === todaySg ? streak : continues ? streak + 1 : 1);
            setPreviewIncrement(lastDay !== todaySg);
            setStreakSyncFailed(false);
            setCelebrationQueue(prev => [...prev, { kind: "remembered" }]);
            navigator.vibrate?.([100, 50, 100, 50, 200]);
          }
        }
        if (prog >= DAILY_GOAL && streakRequestDay.current !== todaySg) {
          // Keep streak/badge persistence independent of the recap and of
          // offline-safe grade syncing. Retry on a later Pass if this request
          // fails, rather than showing the popup a second time.
          streakRequestDay.current = todaySg;
          setStreakSyncing(true);
          setStreakSyncFailed(false);
          updateStreak().then((newStreak) => {
            if(studyAccountRef.current!==user.id)return;
            if (newStreak == null || progressDayRef.current !== todaySg) {
              if (streakRequestDay.current === todaySg) streakRequestDay.current = null;
              setStreakSyncFailed(true);
              return;
            }
            notifyFriendsGoalMet();
            setGoalStreak(newStreak);
            if (newStreak > streak && MAJOR_STREAKS.some(m => m === newStreak)) {
              enqueueExtra({ kind: "streak", count: newStreak }, `streak_${newStreak}`);
            }
          }).catch(error => {
            console.error("Streak update failed:", error);
            if(studyAccountRef.current!==user.id)return;
            if (streakRequestDay.current === todaySg) streakRequestDay.current = null;
            setStreakSyncFailed(true);
          }).finally(() => {if(studyAccountRef.current===user.id)setStreakSyncing(false);});
        }
      }

      // 7. UI Cleanup & Next Card
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }

      const updatedCards = cards.map((c) =>
        c.id === currentCard.id ? { ...c, scores: newScores, last_reviewed_at: scoreTimestamp, ...(reflexPatch ?? {}) } : c,
      );

      setCards(updatedCards);

      // Card mastery milestone toast
      const cardMasteredCheck = (sc: { jp_to_en?: { pass?: number; total?: number; percent?: number }; en_to_jp?: { pass?: number; total?: number; percent?: number } } | undefined) => {
        const jp = sc?.jp_to_en; const en = sc?.en_to_jp;
        return ((jp?.pass ?? 0) >= MASTERY_MIN_TRIES && (jp?.percent ?? 0) >= 70) ||
               ((en?.pass ?? 0) >= MASTERY_MIN_TRIES && (en?.percent ?? 0) >= 70);
      };
      const prevMastered = cards.filter(c => cardMasteredCheck(c.scores)).length;
      const newMastered = updatedCards.filter(c => cardMasteredCheck(c.scores)).length;
      const wasAlreadyMastered = cardMasteredCheck(currentCard.scores);
      const isNowMastered = cardMasteredCheck(newScores);
      if (!wasAlreadyMastered && isNowMastered) {
        setSessionNewMastered((prev) => prev + 1);
        setMasteredToday((prev) => prev + 1);
        if (masteredToday < MASTERED_GOAL && masteredToday + 1 >= MASTERED_GOAL) {
          enqueueExtra({ kind: "mastered", count: MASTERED_GOAL }, `mastered_${singaporeDay()}`);
        }
        supabase.rpc("increment_mastery_count", { target_user_id: user.id })
          .then(({ error }) => { if (error) console.error("Error incrementing mastery count:", error); });
        const level = currentCard.jlpt_level ?? "N5";
        const levelMastered = updatedCards.filter(c => c.jlpt_level === level && cardMasteredCheck(c.scores)).length;
        setCardMasteryToast({ word: currentCard.japanese, level, levelMastered, direction: "up" });
        navigator.vibrate?.([60, 40, 100]);
        setTimeout(() => setCardMasteryToast(null), 2000);
      } else if (wasAlreadyMastered && !isNowMastered) {
        const level = currentCard.jlpt_level ?? "N5";
        const levelMastered = updatedCards.filter(c => c.jlpt_level === level && cardMasteredCheck(c.scores)).length;
        setCardMasteryToast({ word: currentCard.japanese, level, levelMastered, direction: "down" });
        navigator.vibrate?.([40, 30, 60]);
        setTimeout(() => setCardMasteryToast(null), 2000);
      }
      for (const m of [10, 25, 50, 100, 250, 500]) {
        if (newMastered >= m && prevMastered < m) {
          setMilestoneToast({ label: `${m} cards mastered!`, count: m });
          navigator.vibrate?.([80, 40, 120]);
          setTimeout(() => setMilestoneToast(null), 4000);
          break;
        }
      }

      const pool = updatedCards.filter(c =>
        (jlptFilters.length === 0 || jlptFilters.includes(c.jlpt_level as "N5" | "N4" | "N3" | "N2" | "N1")) &&
        (posFilters.length === 0 || posFilters.includes(c.partOfSpeech ?? "noun")) &&
        inStatusFilter(c)
      );
      setCurrentCard(getNextPriorityCard(pool, language, currentCard.id));
      setIsFlipped(false);

      // The fenced score write was scheduled above; every grade is also
      // retained independently in the unchanged review-event queue.
    },
    [
      currentCard,
      user,
      cards,
      language,
      refreshGoalLocal,
      streak,
      sessionStreak,
      t,
      jlptFilters,
      posFilters,
      inStatusFilter,
      showHints,
      reflexMode,
      markRetentionDirty,
      reviewsToday,
      masteredToday,
    ],
  );
  // Add the dependencies used inside the function

  // Reattempt any unfinished daily-goal confirmation while Study stays open.
  // Previously a failed/offline upload could leave the recap on yesterday's
  // streak indefinitely unless the user graded an ELEVENTH card or tapped Retry.
  useEffect(() => {
    if (!active || !user?.id || dailyProgress < DAILY_GOAL) return;
    let cancelled = false;
    let inFlight = false;
    const retry = async () => {
      const today = singaporeDay();
      if (cancelled || inFlight || !navigator.onLine ||
          progressDayRef.current !== today ||
          confirmedStreakDayRef.current === today ||
          streakSyncingRef.current) return;
      inFlight = true;
      setStreakSyncing(true);
      setStreakSyncFailed(false);
      try {
        const result = await updateStreak();
        if (cancelled || progressDayRef.current !== today) return;
        if (result == null) {
          setStreakSyncFailed(true);
        } else {
          setGoalStreak(result);
          setPreviewStreak(null);
          streakRequestDay.current = today;
          setStreakSyncFailed(false);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Automatic streak retry failed:", error);
          setStreakSyncFailed(true);
        }
      } finally {
        inFlight = false;
        if (!cancelled) setStreakSyncing(false);
      }
    };
    // A pending event may be awaiting connection restoration or a prior flush.
    // Do not block a review or render; retry on visibility and periodically.
    const timer = window.setInterval(() => { void retry(); }, 15000);
    const onOnline = () => { void retry(); };
    void retry();
    const onVisible = () => {
      if (document.visibilityState === "visible") void retry();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // updateStreak uses the current authenticated user; don't resubscribe on
    // each grade or score refresh, only on the goal/retry state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, user?.id, dailyProgress >= DAILY_GOAL]);

  // Quick toggle beside the language pill — mirrors the Settings switch so Reflex
  // Mode doesn't require a trip to Cards > Settings to turn on mid-session.
  // Opens Mini Mode (see the `compact` branch of the render below) in a small
  // standalone window the user can drag to the side of their monitor — the point
  // being a tiny, boring-looking window for studying flashcards at work.
  const openMiniPlayer = useCallback(() => {
    window.open("/study?mini=1", "tiger-mini-study", "width=320,height=580,resizable=yes");
  }, []);

  const toggleReflexMode = useCallback(async () => {
    const next = !reflexMode;
    setReflexMode(next);
    setReflexToggleToast(
      next
        ? "⚡ Reflex Mode ON — I'll time how fast you recall each word"
        : "Reflex Mode off",
    );
    setTimeout(() => setReflexToggleToast(null), next ? 3500 : 2000);
    if (user) {
      // Written to localStorage first, synchronously, so this device's own choice
      // is immune to the profile re-fetch below re-reading a not-yet-committed (or
      // momentarily stale) DB row — that re-fetch reruns on every Supabase auth
      // token refresh, which reliably fires right when the app resumes from
      // background, i.e. exactly when a toggle made around then could otherwise
      // get silently reverted a moment later.
      try { localStorage.setItem(reflexModeKey(user.id), String(next)); } catch {}
      await supabase.from("profiles").update({ reflex_mode: next }).eq("id", user.id);
    }
  }, [reflexMode, user]);

  // Mirrors stats/page.tsx's updateAudioSetting — a cut-down quick-settings panel
  // reachable from the Study page's own menu (sound/behavior toggles only, not the
  // whole Settings page), so these don't require navigating away mid-session.
  const updateStudyPref = async (column: "auto_play_jp" | "auto_play_en" | "sfx_enabled" | "swipe_only", value: boolean) => {
    if (!user) return;
    const { error } = await supabase.from("profiles").update({ [column]: value }).eq("id", user.id);
    if (error) return;
    if (column === "auto_play_jp") setAutoPlayJp(value);
    if (column === "auto_play_en") setAutoPlayEn(value);
    if (column === "sfx_enabled") setSfxEnabled(value);
    if (column === "swipe_only") setSwipeOnly(value);
    window.dispatchEvent(new CustomEvent("flashkado:study-preference", {
      detail: { userId: user.id, column, value },
    }));
  };

  // Marks when the current card became "live" for timing purposes — no deadline, just
  // a stopwatch start read back on a Pass. Resets on a new card, or the moment Reflex
  // Mode is turned on for the card already showing.
  useEffect(() => {
    reflexStartRef.current = active && reflexMode ? Date.now() : null;
    reflexFlipMsRef.current = null;
  }, [reflexMode, currentCard?.id, active]);

  // Freezes the elapsed time the instant the card is flipped — that's the recall
  // moment; everything after (reading the back, deciding how to grade) isn't.
  useEffect(() => {
    if (active && reflexMode && isFlipped && reflexStartRef.current != null && reflexFlipMsRef.current == null) {
      reflexFlipMsRef.current = Date.now() - reflexStartRef.current;
    }
  }, [reflexMode, isFlipped, active]);

  // Fast-track for cards never reviewed before — skips the flip/grade ritual
  // and immediately seeds a high-confidence score in both directions so it
  // doesn't clutter the priority queue for words the user already knows.
  const handleAlreadyKnow = useCallback(async () => {
    if (!currentCard || !user || !deckScopeRef.current || studyAccountRef.current!==user.id || historyOpenRef.current) return;
    const scoreScope=deckScopeRef.current;
    const latestLocalScore=_studyScoreFence.latest(scoreScope,currentCard.id)?.scores_json as FlashcardData["scores"]|undefined;

    // Refuse if the card has any prior attempts in either direction — scores
    // may have been empty when the card first rendered (still loading) even
    // though isNewCard looked true in the UI.
    const existingJp = (latestLocalScore??currentCard.scores)?.jp_to_en?.total ?? 0;
    const existingEn = (latestLocalScore??currentCard.scores)?.en_to_jp?.total ?? 0;
    if (existingJp > 0 || existingEn > 0) return;

    const now = Date.now();
    if (now - lastGradeAtRef.current < 400) return;
    lastGradeAtRef.current = now;
    hasInteracted.current = true;

    if (showHints) {
      setShowHints(false);
      try{localStorage.removeItem("show_first_timer_hint");}catch{}
    }

    const knownStats = { pass: MASTERY_MIN_TRIES, fail: 0, total: MASTERY_MIN_TRIES, percent: 100 };
    const newScores = { jp_to_en: knownStats, en_to_jp: knownStats };
    const scoreTimestamp=new Date().toISOString();
    beginGradeWrite(scoreScope,{user_id:user.id,card_id:currentCard.id,scores_json:newScores,updated_at:scoreTimestamp});

    const updatedCards = cards.map((c) =>
      c.id === currentCard.id ? { ...c, scores: newScores, last_reviewed_at: scoreTimestamp } : c,
    );
    setCards(updatedCards);
    setSessionNewMastered((prev) => prev + 1);
    // "I Know This" seeds mastery immediately, so it must count toward
    // today's 20 mastered just like a normal review crossing the mastery bar.
    // Count the card once (not once per direction); do not count synthetic
    // Pass grades as 10 real reviews or advance the daily streak.
    setMasteredToday((prev) => prev + 1);
    if (masteredToday < MASTERED_GOAL && masteredToday + 1 >= MASTERED_GOAL) {
      enqueueExtra({ kind: "mastered", count: MASTERED_GOAL }, `mastered_${singaporeDay()}`);
    }
    supabase.rpc("increment_mastery_count", { target_user_id: user.id })
      .then(({ error }) => { if (error) console.error("Error incrementing mastery count:", error); });

    const level = currentCard.jlpt_level ?? "N5";
    const levelMastered = updatedCards.filter(c =>
      c.jlpt_level === level &&
      ((c.scores?.jp_to_en?.pass ?? 0) >= MASTERY_MIN_TRIES && (c.scores?.jp_to_en?.percent ?? 0) >= 70) ||
      ((c.scores?.en_to_jp?.pass ?? 0) >= MASTERY_MIN_TRIES && (c.scores?.en_to_jp?.percent ?? 0) >= 70)
    ).length;
    setCardMasteryToast({ word: currentCard.japanese, level, levelMastered, direction: "up" });
    navigator.vibrate?.([60, 40, 100]);
    setTimeout(() => setCardMasteryToast(null), 2000);

    const pool = updatedCards.filter(c =>
      (jlptFilters.length === 0 || jlptFilters.includes(c.jlpt_level as "N5" | "N4" | "N3" | "N2" | "N1")) &&
      (posFilters.length === 0 || posFilters.includes(c.partOfSpeech ?? "noun")) &&
      inStatusFilter(c)
    );
    setCurrentCard(getNextPriorityCard(pool, language, currentCard.id));
    setIsFlipped(false);

    // Fenced score write was scheduled before the optimistic card update.
  }, [currentCard, user, cards, language, jlptFilters, posFilters, inStatusFilter, showHints, setCardMasteryToast, masteredToday]);

  // Rolling cap: starring a 31st word bumps whichever one has been starred longest,
  // rather than blocking the action or requiring the user to manage the count by hand.
  const togglePriority = useCallback(async (card: FlashcardData) => {
    if (!user) return;
    const turningOn = !card.is_priority;
    let demotedId: string | null = null;

    if (turningOn) {
      const current = cards.filter((c) => c.is_priority);
      if (current.length >= PRIORITY_CAP) {
        const oldest = [...current].sort((a, b) =>
          (a.prioritized_at || "").localeCompare(b.prioritized_at || ""),
        )[0];
        if (oldest) {
          demotedId = oldest.id;
          await supabase.from("user_scores")
            .update({ is_priority: false, prioritized_at: null })
            .eq("user_id", user.id).eq("card_id", oldest.id);
        }
      }
    }

    const prioritized_at = turningOn ? new Date().toISOString() : null;
    await supabase.from("user_scores")
      .update({ is_priority: turningOn, prioritized_at })
      .eq("user_id", user.id).eq("card_id", card.id);

    const applyPatch = (c: FlashcardData) => {
      if (c.id === card.id) return { ...c, is_priority: turningOn, prioritized_at };
      if (demotedId && c.id === demotedId) return { ...c, is_priority: false, prioritized_at: null };
      return c;
    };
    invalidateDeckForAccount(user.id);
    invalidateCardsTabSnapshot(user.id);
    setCards((prev) => prev.map(applyPatch));
    setCurrentCard((prev) => (prev ? applyPatch(prev) : prev));
  }, [user, cards]);

  // Flashcard caches a freshly-generated mnemonic onto master_cards itself (shared
  // across users), but local state needs the same patch so re-opening it on this
  // card doesn't re-fetch, and so the fix carries over if the user flips back.
  const handleMnemonicGenerated = useCallback((cardId: string, mnemonic: FlashcardData["mnemonic"]) => {
    if(user?.id)invalidateDeckForAccount(user.id);
    const applyPatch = (c: FlashcardData) => (c.id === cardId ? { ...c, mnemonic } : c);
    setCards((prev) => prev.map(applyPatch));
    setCurrentCard((prev) => (prev ? applyPatch(prev) : prev));
  }, [user?.id]);

  // Lazily fills te-form/transitivity/verb-type (verbs, and nouns — Jisho's own tags
  // decide whether a noun is actually suru-capable, since this app stores a suru-capable
  // word as the bare noun, e.g. 勉強 not 勉強する, so there's no way to tell from the
  // word's spelling alone) or adjective-type (い/な) the first time an eligible card
  // missing them gets drawn — a single Jisho lookup, cached onto master_cards forever
  // (shared across every user), same "fetch once, cache on the shared row" shape as the
  // mnemonic feature. Most nouns aren't suru-capable, so most of these checks come back
  // empty — grammarFillAttemptedRef is persisted to localStorage (not just this session)
  // specifically so a plain noun like 猫 only ever gets checked once per device, not
  // once per session forever.
  useEffect(() => {
    if (!currentCard) return;
    const { id: cardId, japanese: word, partOfSpeech } = currentCard;
    const isAdjective = partOfSpeech === "adjective";
    if (partOfSpeech !== "verb" && partOfSpeech !== "noun" && !isAdjective) return;

    const needsFill = isAdjective
      ? currentCard.adjective_type == null
      : currentCard.te_form == null || currentCard.transitivity == null || currentCard.verb_type == null
        // Nouns specifically also need suru_meaning — a suru-capable noun's する usage
        // can mean something different from the noun itself, so it's worth a dedicated
        // check even once the other three fields are already filled.
        || (partOfSpeech === "noun" && currentCard.suru_meaning == null);
    if (!needsFill || grammarFillAttemptedRef.current.has(cardId)) return;
    grammarFillAttemptedRef.current.add(cardId);
    persistGrammarFillCache(grammarFillAttemptedRef.current);

    fetch(`/api/jisho?word=${encodeURIComponent(word)}&classify=true`)
      .then((r) => r.json())
      .then(async (d) => {
        if (!d.found) return;
        const patch: Partial<FlashcardData> = {};
        if (d.teForm) patch.te_form = d.teForm;
        if (d.transitivity) patch.transitivity = d.transitivity;
        if (d.verbType) patch.verb_type = d.verbType;
        if (d.adjectiveType) patch.adjective_type = d.adjectiveType;
        if (d.suruMeaning && !isRedundantSuruMeaning(currentCard.english, d.suruMeaning)) {
          patch.suru_meaning = d.suruMeaning;
        }
        if (Object.keys(patch).length === 0) return;
        const { error } = await supabase.from("master_cards").update(patch).eq("id", cardId);
        if (error) { console.error("Error saving verb/adjective grammar info:", error); return; }
        if(user?.id)invalidateDeckForAccount(user.id);
        const applyPatch = (c: FlashcardData) => (c.id === cardId ? { ...c, ...patch } : c);
        setCards((prev) => prev.map(applyPatch));
        setCurrentCard((prev) => (prev ? applyPatch(prev) : prev));
      })
      .catch(() => {});
    // Re-running on every currentCard object identity change (e.g. a priority toggle)
    // would be wasted work — the ref guard already prevents a double-fetch per id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCard?.id]);

  // Tap-to-explain for the three goal chips — a hover title does nothing on mobile,
  // so these are the actual way most users will learn what each number means.
  const showReviewsHint = () => showAlert(
    "Every card you grade today — right or wrong — counts toward this. Goal: 100/day, enough to make real progress clearing your backlog.",
    { title: "🔁 Reviews Today" },
  );
  const showStillLearningHint = () => showAlert(
    "Words that haven't hit Mastered yet. This is your backlog size, not a daily schedule — it only shrinks as words actually get mastered.",
    { title: "📋 Still Learning" },
  );
  const showMasteredHint = () => showAlert(
    "Words that crossed the Mastered bar today specifically — not just reviewed, actually mastered. Goal: 20/day to stay on pace.",
    { title: "🎯 Mastered Today" },
  );

  // --- 7. AI Sync Logic ---
  useEffect(() => {
    const syncAI = async () => {
      if (!currentCard) return;
      // Full placeholder card (nothing real to show yet) — needs the whole row replaced,
      // so block the card on a loading skeleton while it syncs.
      const needsFullSync = currentCard.english === "Pending AI Sync";
      // Otherwise-normal card that's just missing its example sentence (older cards from
      // before exampleSentence was required, or a generation that returned it empty) —
      // backfill quietly in the background without disturbing the card on screen.
      const needsSentenceOnly = !needsFullSync && !currentCard.exampleSentence?.jp?.trim();
      if (!needsFullSync && !needsSentenceOnly) return;

      if (needsFullSync) setAiLoading(true);
      try {
        const res = await authedFetch("/api/generate", {
          method: "POST",
          body: JSON.stringify({ words: [currentCard.japanese] }),
        });
        if (!res.ok) {
          if (res.status === 429 && !shownGenerateLimitAlertRef.current) {
            shownGenerateLimitAlertRef.current = true;
            showAlert("Daily word-generation limit reached — this keeps the app free for everyone. This card (and any others) will sync automatically once the limit resets tomorrow.");
          }
          return;
        }
        const data = await res.json();
        const fetched = Array.isArray(data) ? data[0] : data;
        // Full sync replaces everything; sentence-only backfill only touches the one
        // field, so it never silently overwrites english/reading the user already knows.
        const patch = needsFullSync ? fetched : { exampleSentence: fetched.exampleSentence };

        await supabase
          .from("master_cards")
          .update(patch)
          .eq("id", currentCard.id);
        if(user?.id)invalidateDeckForAccount(user.id);
        const updated = { ...currentCard, ...patch };
        setCurrentCard(updated);
        setCards((prev) =>
          prev.map((c) => (c.id === currentCard.id ? updated : c)),
        );
      } catch (e) {
        console.error(e);
      } finally {
        if (needsFullSync) setAiLoading(false);
      }
    };
    syncAI();
  }, [currentCard?.id]);

  const onSwipe = (direction: "left" | "right") => {
    if (historyOpenRef.current) return;
    // 🔥 IMPORTANT: Reset the flip state so the NEXT card
    // starts on the front side, whether swiped by mouse or thumb.
    setIsFlipped(false);
    handleScore(direction === "right");
  };

  // Keyboard Controls
  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (historyOpenRef.current) return;
      // 1. Ignore if typing or if key is being held down (auto-repeat)
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.repeat
      ) {
        return;
      }

      switch (e.key) {
        case "Enter":
          e.preventDefault();
          setAudioPulse((prev) => prev + 1);
          break;
        case "ArrowUp":
        case " ": // Spacebar support
          e.preventDefault();
          setIsFlipped((prev) => !prev);
          break;

        case "ArrowRight":
          e.preventDefault();
          handleScore(true);
          // Note: handleScore already calls setIsFlipped(false) in your logic,
          // but keeping it here is a safe double-check.
          setIsFlipped(false);
          break;

        case "ArrowLeft":
          e.preventDefault();
          handleScore(false);
          setIsFlipped(false);
          break;

        default:
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleScore, active]); // Removed isFlipped because we use the functional update (prev => !prev)

  // 1. Calculate Global Stats using your common function (or inline)
  const globalStats = useMemo(() => calculateGlobalStats(cards), [cards]);

  // 2. Select the current mode's data
  const currentMode = language === "jp" ? globalStats.jp : globalStats.en;

  // 3. Simple percentage calculation
  //   const accuracyPercent =
  //     currentMode.tries > 0
  //       ? Math.round((currentMode.pass / currentMode.tries) * 100)
  //       : 0;

  // Grammar-style mastery per mode: each N-level contributes up to 20 pts
  // (cards with ≥70% on the current side / JLPT increment × 20). Mirrors Dashboard.
  const masteryPercent = useMemo(() => {
    const mode = language === "jp" ? "jp_to_en" : "en_to_jp";
    let raw = 0;
    for (const lvl of ["N5", "N4", "N3", "N2", "N1"] as const) {
      const lvlCards = cards.filter(c => c.jlpt_level === lvl);
      const mastered = lvlCards.filter(c => (c.scores?.[mode]?.pass ?? 0) >= MASTERY_MIN_TRIES && (c.scores?.[mode]?.percent ?? 0) >= 70).length;
      raw += Math.min(mastered / JLPT_VOCAB_INCREMENT[lvl], 1) * 20;
    }
    return Math.round(raw);
  }, [cards, language]);

  // 4. Dynamic Colors based on mode
  const modeColorClass =
    language === "jp"
      ? "text-indigo-600 bg-indigo-50 border-indigo-100"
      : "text-orange-600 bg-orange-50 border-orange-100";

  // Get the first name from your profileName state, fallback to "Student" or "..."
  const displayName = profileName ? profileName.split(" ")[0] : "";
  const currentLevel = useMemo(
    () => Math.floor(masteryPercent / 10) + 1,
    [masteryPercent],
  );

  const jlptDistribution = useMemo(() => {
    const counts: Record<"N5" | "N4" | "N3" | "N2" | "N1", number> = {
      N5: 0,
      N4: 0,
      N3: 0,
      N2: 0,
      N1: 0,
    };
    for (const c of cards) {
      if (c.jlpt_level && c.jlpt_level in counts) counts[c.jlpt_level]++;
    }
    return counts;
  }, [cards]);
  const jlptTotal = cards.length;
  const jlptTaggedTotal = (["N5", "N4", "N3", "N2", "N1"] as const).reduce(
    (sum, l) => sum + jlptDistribution[l], 0
  );
  // Mastery per level (independent of the active JLPT/POS filters — this is the deck
  // overview, not "what I'm currently studying") — same Mastered rule used everywhere
  // else: ≥5 passes at ≥70% in the direction currently being studied.
  const jlptLevelMasteryAll = useMemo(() => {
    const mode = language === "jp" ? "jp_to_en" : "en_to_jp";
    const out: Record<"N5" | "N4" | "N3" | "N2" | "N1", number> = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0 };
    for (const level of ["N5", "N4", "N3", "N2", "N1"] as const) {
      const levelCards = cards.filter((c) => c.jlpt_level === level);
      const known = levelCards.filter((c) => (c.scores?.[mode]?.pass ?? 0) >= MASTERY_MIN_TRIES && (c.scores?.[mode]?.percent ?? 0) >= 70).length;
      out[level] = levelCards.length > 0 ? Math.round((known / levelCards.length) * 100) : 0;
    }
    return out;
  }, [cards, language]);
  // Mastery per part of speech — same convention: independent of the active filters,
  // since it's describing the deck, not what's about to be studied.
  const posMasteryAll = useMemo(() => {
    const mode = language === "jp" ? "jp_to_en" : "en_to_jp";
    const out: Record<string, number> = {};
    for (const pos of FILTERABLE_PARTS_OF_SPEECH) {
      const posCards = cards.filter((c) => (c.partOfSpeech ?? "noun") === pos);
      const known = posCards.filter((c) => (c.scores?.[mode]?.pass ?? 0) >= MASTERY_MIN_TRIES && (c.scores?.[mode]?.percent ?? 0) >= 70).length;
      out[pos] = posCards.length > 0 ? Math.round((known / posCards.length) * 100) : 0;
    }
    return out;
  }, [cards, language]);
  const dominantJlptLevel = useMemo(() => {
    const levels = (["N5", "N4", "N3", "N2", "N1"] as const);
    return levels.reduce((best, level) =>
      jlptDistribution[level] > jlptDistribution[best] ? level : best, levels[0]);
  }, [jlptDistribution]);
  const prevMasteryRef = useRef<{ percent: number; lang: "jp" | "en"; filter: string } | null>(null);
  const [levelUpToast, setLevelUpToast] = useState<{ level: string; lang: "jp" | "en"; direction: "up" | "down"; filter?: string } | null>(null);

  const filteredCards = useMemo(
    () => cards.filter(c =>
      (jlptFilters.length === 0 || jlptFilters.includes(c.jlpt_level as "N5" | "N4" | "N3" | "N2" | "N1")) &&
      (posFilters.length === 0 || posFilters.includes(c.partOfSpeech ?? "noun")) &&
      inStatusFilter(c)
    ),
    [cards, jlptFilters, posFilters, inStatusFilter],
  );

  // No real schedule to check against (no next_review_at tracking), so this isn't a
  // literal SRS due-count — it's a heuristic: anything not yet Mastered (same
  // pass>=5 && percent>=70-in-either-direction bar used everywhere else in the app,
  // e.g. the Profile page's Mastered/Struggling split), whether that's a brand-new
  // card or a weak one. "Still Learning" rather than "Due" since it's a static
  // backlog size, not a day-to-day schedule.
  const stillLearningCount = useMemo(() => {
    return filteredCards.filter((c) => {
      const jp = c.scores?.jp_to_en;
      const en = c.scores?.en_to_jp;
      const isMastered =
        ((jp?.pass ?? 0) >= MASTERY_MIN_TRIES && (jp?.percent ?? 0) >= 70) ||
        ((en?.pass ?? 0) >= MASTERY_MIN_TRIES && (en?.percent ?? 0) >= 70);
      return !isMastered;
    }).length;
  }, [filteredCards]);

  // Mastery % for the selected N-level(s) (known cards ≥70% in current mode / total selected)
  const jlptLevelMastery = useMemo(() => {
    if (jlptFilters.length === 0 || filteredCards.length === 0) return null;
    const mode = language === "jp" ? "jp_to_en" : "en_to_jp";
    const known = filteredCards.filter(c => (c.scores?.[mode]?.pass ?? 0) >= MASTERY_MIN_TRIES && (c.scores?.[mode]?.percent ?? 0) >= 70).length;
    return Math.round((known / filteredCards.length) * 100);
  }, [filteredCards, jlptFilters, language]);

  // Rolling "recently reviewed" list — naturally deduped (one row per card) and
  // naturally rolling (re-reviewing a card just moves it back to the top).
  // Adding a word also touches user_scores (it creates the zeroed scores_json
  // row), so last_reviewed_at alone isn't enough to mean "actually reviewed" —
  // require at least one real pass/fail too, or brand-new words show up here.
  const historyList = useMemo(() => {
    return cards
      .filter((c) => !!c.last_reviewed_at && ((c.scores?.jp_to_en?.total ?? 0) + (c.scores?.en_to_jp?.total ?? 0)) > 0)
      .sort((a, b) => (b.last_reviewed_at || "").localeCompare(a.last_reviewed_at || ""))
      .slice(0, 20);
  }, [cards]);

  const historyPeek = getRecentlyReviewedPeek(cards, peekCardId, historyOwner?.userId, user?.id, completeDeckRef.current?.userId);

  // Progress snapshots derived from existing study scores. These are not
  // longitudinal retention measurements; a true 7/30-day rate needs review events.
  const retentionSnapshot = useMemo(() => {
    let recognitionPass = 0, recognitionTotal = 0, recallPass = 0, recallTotal = 0;
    let weak = 0, reviewed = 0, olderThanWeek = 0;
    const now = Date.now();
    for (const card of cards) {
      const jp = card.scores?.jp_to_en;
      const en = card.scores?.en_to_jp;
      recognitionPass += jp?.pass ?? 0;
      recognitionTotal += jp?.total ?? 0;
      recallPass += en?.pass ?? 0;
      recallTotal += en?.total ?? 0;
      if ((jp?.total ?? 0) + (en?.total ?? 0) > 0) {
        reviewed++;
        const combinedTotal = (jp?.total ?? 0) + (en?.total ?? 0);
        if (combinedTotal >= 3 && (recognitionTotal >= 0) &&
            ((jp?.pass ?? 0) + (en?.pass ?? 0)) / combinedTotal < 0.5) weak++;
        const stamp = card.last_reviewed_at ? Date.parse(card.last_reviewed_at) : NaN;
        if (Number.isFinite(stamp) && now - stamp >= 7 * 86400000) olderThanWeek++;
      }
    }
    return { recognition: recognitionTotal ? Math.round(100 * recognitionPass / recognitionTotal) : null,
      recall: recallTotal ? Math.round(100 * recallPass / recallTotal) : null,
      weak, reviewed, olderThanWeek };
  }, [cards]);

  // Level-up detection: track whichever % is visible — per-N-level(s) when filtered, overall when "All"
  const trackedPercent = jlptFilters.length > 0 ? (jlptLevelMastery ?? masteryPercent) : masteryPercent;
  useEffect(() => {
    const prev = prevMasteryRef.current;
    // Always update ref silently on first run or context switch
    if (prev === null || prev.lang !== language || prev.filter !== jlptFilterKey) {
      prevMasteryRef.current = { percent: trackedPercent, lang: language, filter: jlptFilterKey };
      return;
    }
    // Suppress toast if user hasn't actually scored a card yet this session
    // (prevents false positives from background data refresh on tab switch)
    if (!hasInteracted.current) {
      prevMasteryRef.current = { percent: trackedPercent, lang: language, filter: jlptFilterKey };
      return;
    }
    if (trackedPercent > prev.percent) {
      setLevelUpToast({ level: `${trackedPercent}%`, lang: language, direction: "up", filter: jlptFilterLabel });
      navigator.vibrate?.([60, 40, 100]);
      setTimeout(() => setLevelUpToast(null), 4000);
    }
    prevMasteryRef.current = { percent: trackedPercent, lang: language, filter: jlptFilterKey };
  }, [trackedPercent, language, jlptFilterKey, jlptFilterLabel]);

  // Reset to a card from the new pool whenever the filter changes (skip initial mount).
  useEffect(() => {
    if (!jlptFilterInitialized.current) {
      jlptFilterInitialized.current = true;
      return;
    }
    setCurrentCard(getNextPriorityCard(filteredCards, language));
    setIsFlipped(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jlptFilterKey, posFilterKey, statusFilterKey, reviewWeek, cardTypeFilter, situationKey]);

  if(user?.id&&lastStudyAccountRef.current!==user.id)return <LoadingScreen/>;
  // Show full-screen loading until the first deck fetch completes
  if (!hasLoadedOnce) {
    if (deckLoadError) return <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 px-6 text-center"><p className="font-bold text-slate-800">Unable to load your complete deck.</p><button className="rounded-xl bg-indigo-600 px-6 py-3 font-bold text-white" onClick={() => void fetchInitialData(true)}>Retry</button></div>;
    if (environmentFailed) return <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 px-6 text-center"><p className="font-bold text-slate-800">Unable to load your cards.</p><p className="text-sm text-slate-500">{environmentError || "Unable to reach the profile or deck service. Please retry."}</p><button className="rounded-xl bg-indigo-600 px-6 py-3 font-bold text-white" onClick={() => setEnvironmentAttempt(n => n + 1)}>Retry</button></div>;
    return <LoadingScreen />;
  }

  // Mini Mode — a stripped-down layout so flashcards can run discreetly in a
  // corner of the screen: just the card, the language/reflex toggles, and
  // Pass/Fail. No header, stats, modals, or starter-pack chrome. Triggered either
  // by the "Pop out" popup player (?mini=1 → `compact`) or by shrinking the main
  // window itself on a desktop (`autoMiniViewport`).
  if (isMiniMode) {
    return (
      <main className="fixed inset-0 h-[100dvh] w-full bg-slate-50 flex flex-col items-center justify-between p-3 gap-3 touch-none select-none overflow-hidden">
        <div className="w-full flex items-center justify-between gap-1.5 shrink-0">
          <button
            onClick={toggleReflexMode}
            title="Reflex Mode"
            className={`shrink-0 flex items-center justify-center w-8 h-8 rounded-xl border transition-all active:scale-95 ${
              reflexMode
                ? "bg-indigo-600 border-indigo-600 text-white"
                : "bg-white border-slate-200 text-slate-400"
            }`}
          >
            <Zap size={13} fill={reflexMode ? "currentColor" : "none"} />
          </button>
          <button
            onClick={() => setShowMiniFilters(true)}
            title="Filter by Level / Part of Speech"
            className={`relative shrink-0 flex items-center justify-center w-8 h-8 rounded-xl border transition-all active:scale-95 ${
              selectedJlptLevels.length > 0 || selectedPos.length > 0
                ? "bg-indigo-600 border-indigo-600 text-white"
                : "bg-white border-slate-200 text-slate-400"
            }`}
          >
            <Filter size={13} />
          </button>
          <div className="flex-1 min-w-0 flex items-center justify-center gap-1.5 overflow-hidden">
            {currentCard && <span className={`shrink-0 rounded-full border px-2 py-1 text-[10px] leading-none font-black uppercase ${LEARNING_STATUS_STYLE[getCardLearningStatus(currentCard)]}`}>{LEARNING_STATUS_LABEL[getCardLearningStatus(currentCard)]}</span>}
            <span className="min-w-0 text-[9px] font-black text-slate-400 uppercase truncate">
              {currentCard?.scores?.[language === "jp" ? "jp_to_en" : "en_to_jp"]?.percent ?? 0}% {t.accuracy}
            </span>
          </div>
          <button
            onClick={() => setLanguage((l) => (l === "jp" ? "en" : "jp"))}
            title={language === "jp" ? t.recognition : t.recall}
            className="shrink-0 flex items-center justify-center w-8 h-8 rounded-xl border border-slate-200 bg-white active:scale-95 transition-all"
          >
            <span className="text-sm leading-none">{language === "jp" ? "🇯🇵" : "🇺🇸"}</span>
          </button>
        </div>

        <div className="relative w-full flex-1 min-h-0 flex items-center justify-center">
          <AnimatePresence>
            {swipeFeedback && (
              <motion.div
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14, ease: "easeOut" }}
                className="absolute inset-x-0 top-2 z-[100] flex justify-center pointer-events-none"
              >
                <div
                  className={`px-4 py-2 rounded-full font-black text-base shadow-xl border-2 flex items-center gap-1.5 ${
                    swipeFeedback.isPass
                      ? "bg-emerald-500 text-white border-emerald-400"
                      : "bg-rose-500 text-white border-rose-400"
                  }`}
                >
                  <span>{swipeFeedback.percent}%</span>
                  {swipeFeedback.reflexMs != null && (
                    <span className="flex items-center gap-0.5 text-xs font-bold opacity-90">
                      <Zap size={11} fill="currentColor" />
                      {(swipeFeedback.reflexMs / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {cards.length > 0 && currentCard ? (
            <MiniFlashcard
              key={currentCard.id}
              card={currentCard}
              language={language}
              isFlipped={isFlipped}
              onFlip={value => { setIsFlipped(value); }}
              onSwipe={onSwipe}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-slate-300 text-xs font-bold">
              {t.syncing_deck}
            </div>
          )}
        </div>

        {showMiniFilters && (
          <div className="fixed inset-0 z-[300] bg-slate-900/95 flex flex-col p-4 overflow-y-auto">
            <div className="flex items-center justify-between mb-4 shrink-0">
              <p className="text-white font-black text-xs uppercase tracking-widest">Filter</p>
              <button onClick={() => setShowMiniFilters(false)} className="text-slate-400 hover:text-white active:scale-90 transition-all">
                <X size={18} />
              </button>
            </div>

            <div className={statusFilters.length > 0 ? "opacity-40 pointer-events-none" : ""}>
              <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2">
                Level{statusFilters.length > 0 ? " (unavailable with Focus)" : ""}
              </p>
              <div className="flex gap-1.5 flex-wrap mb-5">
                {(["All", "N5", "N4", "N3", "N2", "N1"] as const).map((lvl) => {
                  const isAll = lvl === "All";
                  const isActive = isAll ? selectedJlptLevels.length === 0 : jlptFilters.includes(lvl);
                  return (
                    <button
                      key={lvl}
                      onClick={() => {
                        if (isAll) { setJlptFilters([]); return; }
                        setJlptFilters(
                          jlptFilters.includes(lvl)
                            ? jlptFilters.filter((l) => l !== lvl)
                            : [...jlptFilters, lvl],
                        );
                      }}
                      className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all active:scale-95 ${
                        isActive
                          ? isAll
                            ? "bg-white text-slate-900 border-white"
                            : JLPT_BADGE_COLOR[lvl]
                          : "bg-transparent text-slate-500 border-slate-700"
                      }`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
            </div>

            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2">Part of Speech</p>
            <div className="flex gap-1.5 flex-wrap">
              {(["All", ...FILTERABLE_PARTS_OF_SPEECH] as const).map((pos) => {
                const isAll = pos === "All";
                const isActive = isAll ? selectedPos.length === 0 : posFilters.includes(pos);
                return (
                  <button
                    key={pos}
                    onClick={() => {
                      if (isAll) { setPosFilters([]); return; }
                      setPosFilters(
                        posFilters.includes(pos)
                          ? posFilters.filter((p) => p !== pos)
                          : [...posFilters, pos],
                      );
                    }}
                    className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all active:scale-95 ${
                      isActive
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-transparent text-slate-500 border-slate-700"
                    }`}
                  >
                    {pos}
                  </button>
                );
              })}
            </div>

            <div className="h-px bg-slate-700 my-4 shrink-0" />
            <CardMetadataFilters cardType={cardTypeFilter} onCardTypeChange={setCardTypeFilter} selectedTags={situationFilters} onTagsChange={setSituationFilters} tags={availableTags} dark />
            <div className="h-px bg-slate-700 my-4 shrink-0" />
            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-2">Last reviewed</p>
              <div className="flex gap-2 flex-wrap mb-5">
                {["All time","This week","Last week","2 weeks ago","3 weeks ago","4 weeks ago","Never reviewed"].map((label,i)=>{
                  const value=i===0?null:i===6?-1:i-1;
                  return <button key={label} onClick={()=>{setDateAnchor(Date.now());setReviewWeek(value);}} className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all ${reviewWeek===value?"bg-indigo-600 text-white border-indigo-600":"bg-slate-50 text-slate-500 border-slate-200"}`}>{label}</button>;
                })}
              </div>
              <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2">Focus</p>
            <div className="flex gap-1.5 flex-wrap mb-5">
              {([
                ["leech", "Leech"],
                ["strugglingToday", "Struggling Today"],
                ["slowReflex", "Slow Reflex"],
              ] as const).map(([key, label]) => {
                const isActive = statusFilters.includes(key);
                return (
                  <button
                    key={key}
                    onClick={() => toggleStatusFilter(key)}
                    className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all active:scale-95 ${
                      isActive ? "bg-amber-500 text-white border-amber-500" : "bg-transparent text-slate-500 border-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <button
              onClick={() => setShowMiniFilters(false)}
              className="mt-auto pt-6 w-full bg-indigo-600 text-white py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest active:scale-95 transition-all shrink-0"
            >
              Done
            </button>
          </div>
        )}
      </main>
    );
  }

  if (showSourceStudy && user && active) return <SourceStudy userId={user.id} type="situation" onClose={()=>setShowSourceStudy(false)}/>;
  return (
    <>
      {/* 1. Add the opening fragment here */}
      <main ref={studyMainRef} tabIndex={-1} inert={showHistoryModal} className="fixed inset-0 md:left-56 h-[100dvh] w-full md:w-auto bg-slate-50 flex flex-col items-center overflow-hidden touch-none font-sans select-none pb-safe">
        {hasOnboarded === false && (
          <OnboardingModal
            defaultName={
              user?.user_metadata?.full_name || user?.user_metadata?.name || ""
            }
            userId={user?.id || ""}
            onComplete={(added) =>
              added ? window.location.reload() : setHasOnboarded(true)
            }
          />
        )}

        {/* Level Toast (Up / Down) */}
        <AnimatePresence>
          {levelUpToast && (
            <motion.div
              initial={{ opacity: 0, y: 80, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 60, scale: 0.92 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-24 md:bottom-12 left-0 md:left-56 right-0 z-[200] flex justify-center pointer-events-none px-6"
            >
              <motion.div
                animate={levelUpToast.direction === "up" ? {
                  boxShadow: [
                    "0 0 0 0px rgba(99,102,241,0)",
                    "0 0 0 10px rgba(99,102,241,0.12)",
                    "0 0 0 0px rgba(99,102,241,0)",
                  ],
                } : {}}
                transition={{ duration: 1.4, repeat: 2, ease: "easeInOut" }}
                className={`relative overflow-hidden bg-white rounded-3xl shadow-2xl border px-8 py-5 flex items-center gap-5 max-w-sm w-full ${
                  levelUpToast.direction === "up"
                    ? "border-indigo-100 shadow-indigo-200/50"
                    : "border-amber-100 shadow-amber-200/40"
                }`}
              >
                {/* Shimmer sweep on level up */}
                {levelUpToast.direction === "up" && (
                  <motion.div
                    initial={{ x: "-100%" }}
                    animate={{ x: "250%" }}
                    transition={{ duration: 0.75, delay: 0.2, ease: "easeOut" }}
                    className="absolute inset-0 bg-gradient-to-r from-transparent via-white/70 to-transparent pointer-events-none z-10"
                  />
                )}

                {/* Icon */}
                <motion.div
                  initial={{ scale: 0, rotate: levelUpToast.direction === "up" ? -30 : 15 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", stiffness: 450, damping: 14, delay: 0.08 }}
                  className={`shrink-0 w-12 h-12 rounded-2xl flex items-center justify-center text-2xl ${
                    levelUpToast.direction === "up" ? "bg-indigo-50" : "bg-amber-50"
                  }`}
                >
                  {levelUpToast.direction === "up" ? "🎖️" : "📉"}
                </motion.div>

                {/* Text */}
                <div className="flex flex-col gap-1 z-10">
                  <motion.p
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.18 }}
                    className="text-slate-800 font-black text-sm uppercase tracking-widest leading-none"
                  >
                    {levelUpToast.direction === "up" ? "Level Up!" : "Level Down"}
                  </motion.p>
                  <motion.p
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.28 }}
                    className={`font-bold text-[11px] uppercase tracking-wider leading-none mt-1 ${
                      levelUpToast.direction === "up" ? "text-indigo-500" : "text-amber-500"
                    }`}
                  >
                    {levelUpToast.filter ? `${levelUpToast.filter} · ` : ""}
                    {levelUpToast.lang === "jp" ? "🇯🇵 Recognition" : "🇺🇸 Recall"} is now{" "}
                    <span className="font-black">{levelUpToast.level}</span>
                  </motion.p>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Per-Card Mastery Toast */}
        <AnimatePresence>
          {cardMasteryToast && (
            <motion.div
              initial={{ opacity: 0, y: -40, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -30, scale: 0.94 }}
              transition={{ type: "spring", stiffness: 340, damping: 26 }}
              className="fixed top-[8.5rem] md:top-12 left-0 md:left-56 right-0 z-[200] flex justify-center pointer-events-none px-6"
            >
              <div className={`bg-white rounded-3xl shadow-2xl px-5 py-3.5 flex items-center gap-3 max-w-xs w-full border ${
                cardMasteryToast.direction === "up"
                  ? "shadow-emerald-100/60 border-emerald-100"
                  : "shadow-rose-100/60 border-rose-100"
              }`}>
                <motion.div
                  initial={{ scale: 0, rotate: cardMasteryToast.direction === "up" ? -30 : 30 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", stiffness: 500, damping: 14, delay: 0.05 }}
                  className="text-2xl shrink-0"
                >
                  {cardMasteryToast.direction === "up" ? "⭐" : "💔"}
                </motion.div>
                <div className="min-w-0 flex-1">
                  <p className={`font-black text-[10px] uppercase tracking-widest leading-none ${
                    cardMasteryToast.direction === "up" ? "text-emerald-600" : "text-rose-500"
                  }`}>
                    {cardMasteryToast.direction === "up" ? "Mastered" : "Lost"}
                  </p>
                  <p className="text-slate-800 font-black text-base leading-tight truncate mt-0.5">{cardMasteryToast.word}</p>
                </div>
                <div className="shrink-0 text-right flex flex-col items-end gap-1.5">
                  <span className={`inline-block font-black text-xs uppercase tracking-wider px-3 py-1 rounded-full leading-none border ${JLPT_BADGE_COLOR[cardMasteryToast.level as "N5" | "N4" | "N3" | "N2" | "N1"] ?? "bg-slate-100 text-slate-700 border-slate-200"}`}>
                    {cardMasteryToast.level}
                  </span>
                  <div className="flex items-baseline gap-1 justify-end">
                    <motion.span
                      key={toastAnimCount}
                      initial={{ scale: 1.45, color: cardMasteryToast.direction === "up" ? "#10b981" : "#f43f5e" }}
                      animate={{ scale: 1, color: "#334155" }}
                      transition={{ type: "spring", stiffness: 380, damping: 14 }}
                      className="font-black text-2xl tabular-nums leading-none inline-block"
                    >
                      {toastAnimCount}
                    </motion.span>
                    <AnimatePresence>
                      {toastPhase === "split" && (
                        <motion.span
                          key="delta"
                          initial={{ x: 8, opacity: 0 }}
                          animate={{ x: 0, opacity: 1 }}
                          exit={{ x: -10, opacity: 0, scale: 0.5 }}
                          transition={{ type: "spring", stiffness: 420, damping: 18 }}
                          className={`font-black text-xl tabular-nums leading-none ${
                            cardMasteryToast.direction === "up" ? "text-emerald-500" : "text-rose-500"
                          }`}
                        >
                          {cardMasteryToast.direction === "up" ? "+1" : "-1"}
                        </motion.span>
                      )}
                    </AnimatePresence>
                  </div>
                  <span className="text-slate-400 text-[10px] font-bold leading-none">mastered</span>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Reflex Mode Toggle Toast */}
        <AnimatePresence>
          {reflexToggleToast && (
            <motion.div
              initial={{ opacity: 0, y: -20, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -16, scale: 0.92 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed top-24 md:top-8 left-0 right-0 z-[200] flex justify-center pointer-events-none px-6"
            >
              <div className="bg-slate-900 text-white rounded-2xl shadow-2xl px-5 py-3 flex items-center gap-2 max-w-sm">
                <p className="font-bold text-xs text-center leading-snug">
                  {reflexToggleToast}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Combo Milestone Toast */}
        <AnimatePresence>
          {comboToast && (
            <motion.div
              initial={{ opacity: 0, y: 80, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 60, scale: 0.92 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-24 md:bottom-12 left-0 md:left-56 right-0 z-[200] flex justify-center pointer-events-none px-6"
            >
              <div className="bg-white rounded-3xl shadow-2xl shadow-orange-100/60 border border-orange-100 px-8 py-5 flex items-center gap-4 max-w-sm w-full">
                <motion.div
                  animate={{ rotate: [0, -15, 15, -10, 10, 0] }}
                  transition={{ duration: 0.6, delay: 0.1 }}
                  className="text-3xl shrink-0"
                >
                  🔥
                </motion.div>
                <p className="text-slate-800 font-black text-sm uppercase tracking-widest leading-none">
                  {comboToast}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* JLPT Filter Applied Toast — confirms the filter actually changed, since the
            breakdown modal closes silently otherwise and the effect isn't obvious. */}
        <AnimatePresence>
          {jlptFilterToast && (
            <motion.div
              initial={{ opacity: 0, y: 80, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 60, scale: 0.92 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-24 md:bottom-12 left-0 md:left-56 right-0 z-[200] flex justify-center pointer-events-none px-6"
            >
              <div className="bg-white rounded-3xl shadow-2xl shadow-indigo-100/60 border border-indigo-100 px-6 py-3.5 flex items-center gap-3 max-w-sm w-full">
                <span className="text-xl shrink-0">🎯</span>
                <p className="text-slate-800 font-black text-xs uppercase tracking-widest leading-none">
                  {jlptFilterToast}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Card Milestone Toast */}
        <AnimatePresence>
          {milestoneToast && (
            <motion.div
              initial={{ opacity: 0, y: 80, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 60, scale: 0.92 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-24 md:bottom-12 left-0 md:left-56 right-0 z-[200] flex justify-center pointer-events-none px-6"
            >
              <div className="bg-white rounded-3xl shadow-2xl shadow-amber-100/60 border border-amber-100 px-8 py-5 flex items-center gap-4 max-w-sm w-full">
                <motion.div
                  initial={{ scale: 0, rotate: -20 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", stiffness: 450, damping: 14, delay: 0.08 }}
                  className="text-3xl shrink-0"
                >
                  🏅
                </motion.div>
                <div>
                  <p className="text-slate-800 font-black text-sm uppercase tracking-widest leading-none">
                    {milestoneToast.label}
                  </p>
                  <p className="text-amber-500 font-bold text-[11px] uppercase tracking-wider mt-1">
                    Keep it up!
                  </p>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* --- 1. MOBILE NAVIGATION --- */}
        <div className="md:hidden sticky top-0 relative w-full z-50 px-3 py-2 flex justify-between items-start gap-2 bg-slate-50/80 backdrop-blur-md">
          <div className="flex flex-col gap-1 pointer-events-auto min-w-0 flex-1">
            <div className="flex items-center gap-3 min-w-0">
            <Link href="/" className="active:scale-95 transition-transform shrink-0">
              <Logo className="w-10 h-12" />
            </Link>
            <div className="flex flex-col gap-1.5 bg-white/80 backdrop-blur-md px-3 py-2 rounded-2xl border border-white shadow-sm min-w-0 flex-1 max-w-[min(190px,38vw)]">
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-[10px] font-black uppercase tracking-tight text-slate-800 italic leading-none truncate min-w-0">
                  {profileName?.split(" ")[0] || ""}
                </span>
                <span className="text-[8px] font-black uppercase tracking-widest text-slate-400 whitespace-nowrap shrink-0">
                  {t.mastery}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <div className="relative flex-1 h-1.5 bg-slate-200/50 rounded-full overflow-hidden">
                  <div
                    className={`h-full origin-left transition-transform duration-300 ease-out motion-reduce:transition-none ${language === "jp" ? "bg-indigo-500" : "bg-orange-500"}`}
                    style={{ width: "100%", transform: `scaleX(${masteryPercent / 100})`, willChange: "transform" }}
                  />
                </div>
                <span className="text-[9px] font-black text-slate-500 min-w-[28px] text-right tabular-nums">
                  {masteryPercent}%
                </span>
              </div>
              {jlptTotal > 0 && (
                <div className="flex items-center gap-1 mt-0.5">
                  <button
                    onClick={() => setShowJlptBreakdown(true)}
                    className="flex flex-1 min-w-0 items-center gap-1 active:scale-95 transition-transform"
                  >
                    <div className="flex-1 h-1.5 rounded-full overflow-hidden flex bg-slate-200">
                      {selectedJlptLevels.length > 0 ? (
                        <>
                          <div className={`h-full ${JLPT_BAR_COLOR[selectedJlptLevels[0]]}`} style={{ width: `${jlptLevelMastery ?? 0}%` }} />
                          <div className={`h-full ${JLPT_BAR_LIGHT_COLOR[selectedJlptLevels[0]]}`} style={{ width: `${100 - (jlptLevelMastery ?? 0)}%` }} />
                        </>
                      ) : (["N5", "N4", "N3", "N2", "N1"] as const).map((level) => {
                        const pct = jlptTaggedTotal > 0 ? (jlptDistribution[level] / jlptTaggedTotal) * 100 : 0;
                        if (pct === 0) return null;
                        return <div key={level} className={JLPT_BAR_COLOR[level]} style={{ width: `${pct}%` }} />;
                      })}
                    </div>
                    <span className={`text-[9px] font-black uppercase tracking-tight truncate ${selectedJlptLevels.length === 1 ? JLPT_BADGE_COLOR[selectedJlptLevels[0]].split(" ")[1] : selectedJlptLevels.length > 1 ? "text-indigo-600" : "text-slate-500"}`}>
                      {jlptFilterLabel
                        ? `${jlptFilterLabel} ${jlptLevelMastery ?? 0}%`
                        : `${dominantJlptLevel} ${jlptTaggedTotal > 0 ? Math.round((jlptDistribution[dominantJlptLevel] / jlptTaggedTotal) * 100) : 0}%`}
                      <span className="opacity-40 font-normal"> ›</span>
                    </span>
                  </button>
                  {selectedJlptLevels.length > 0 && (
                    <button
                      onClick={() => setJlptFilters([])}
                      className="shrink-0 text-[10px] font-black leading-none px-1 py-0.5 rounded active:scale-95 transition-all bg-slate-800 text-white"
                    >
                      ×
                    </button>
                  )}
                </div>
              )}
            </div>
            </div>
          </div>
          {/* Top-right controls — Study Circle + Mode toggle */}
          <div className="flex flex-col items-end gap-1 pointer-events-auto shrink-0 max-w-[52%]">
            <div className="relative flex items-center gap-2 shrink-0">
              <button
                onClick={toggleReflexMode}
                title="Reflex Mode"
                aria-label="Reflex Mode"
                aria-pressed={reflexMode}
                className={`shrink-0 relative flex items-center justify-center gap-1.5 px-2.5 h-10 rounded-2xl border shadow-sm active:scale-95 transition-all ${
                  reflexMode
                    ? "bg-indigo-600 border-indigo-600 text-white"
                    : "bg-white/80 backdrop-blur-md border-white text-slate-500"
                }`}
              >
                <Zap size={16} fill={reflexMode ? "currentColor" : "none"} />
                <span className="text-[11px] font-black whitespace-nowrap">Reflex Mode</span>
              </button>
              {/* Collapsed behind a single trigger — the dropdown below is absolutely
                  positioned so opening it never pushes the card/content down. */}
              <button
                onClick={() => setShowQuickMenu((v) => !v)}
                className="shrink-0 relative flex items-center justify-center w-11 h-11 rounded-2xl border bg-white/80 backdrop-blur-md border-white shadow-sm active:scale-95 transition-all"
                title="More"
              >
                {showQuickMenu ? <X size={18} className="text-slate-500" /> : <Menu size={18} className="text-slate-500" />}
                {!showQuickMenu && (pendingWordCount > 0 || friends.some((f) => f.status === "pending" && !f.isSentByMe)) && (
                  <span className="absolute -top-1 -right-1 bg-rose-500 text-white text-[9px] font-black rounded-full w-5 h-5 flex items-center justify-center border-2 border-white">
                    {pendingWordCount > 0 ? pendingWordCount : ""}
                  </span>
                )}
              </button>
              <AnimatePresence>
                {showQuickMenu && (
                  <motion.div
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.15 }}
                    className="absolute top-full right-0 mt-2 flex flex-col items-end gap-2 z-[60]"
                  >
                    <button
                      type="button"
                      onClick={() => { setLanguage(l => l === "jp" ? "en" : "jp"); setShowQuickMenu(false); }}
                      title={language === "jp" ? "Switch to Recall" : "Switch to Recognition"}
                      aria-label={language === "jp" ? "Switch to Recall" : "Switch to Recognition"}
                      className="flex items-center justify-center w-11 h-11 rounded-2xl border border-white bg-white shadow-sm active:scale-95 transition-all"
                    >
                      <span className="text-lg">{language === "jp" ? "🇯🇵" : "🇺🇸"}</span>
                    </button>
                    <button
                      onClick={() => { setIsSocialOpen(true); setShowQuickMenu(false); }}
                      className="relative flex items-center justify-center w-11 h-11 rounded-2xl border border-white bg-white shadow-sm active:scale-95 transition-all"
                    >
                      <span className="text-lg">👥</span>
                      {friends.some((f) => f.status === "pending" && !f.isSentByMe) && (
                        <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-orange-500 rounded-full border border-white" />
                      )}
                    </button>
                    <button type="button" onClick={() => { setShowJlptBreakdown(true); setShowQuickMenu(false); }} title="Study Filters" aria-label="Study Filters" className="relative flex items-center justify-center w-11 h-11 rounded-2xl border border-white bg-white shadow-sm active:scale-95 transition-all">
                      <Filter size={19} className="text-slate-500" />
                      {statusFilters.length > 0 && <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-500 border-2 border-white" />}
                    </button>
                    <button type="button" onClick={() => { setShowMobileInsights(true); setShowQuickMenu(false); }} title="Learning Insights" aria-label="Learning Insights" className="relative flex items-center justify-center w-11 h-11 rounded-2xl border border-white bg-white shadow-sm active:scale-95 transition-all">
                      <ChartNoAxesColumn size={19} className="text-indigo-500" />
                    </button>
                    <button
                      type="button" onClick={openHistoryModal} disabled={!canOpenHistory} aria-label={reflexMode ? "Turn off Reflex Mode to open Recently Reviewed" : "Recently Reviewed"}
                      className="flex items-center justify-center w-11 h-11 rounded-2xl border border-white bg-white shadow-sm active:scale-95 transition-all"
                      title={reflexMode ? "Turn off Reflex Mode to open Recently Reviewed" : "Recently Reviewed"}
                    >
                      <History size={18} className="text-slate-500" />
                    </button>
                    <button
                      onClick={() => { setShowQuickSettings(true); setShowQuickMenu(false); }}
                      className="flex items-center justify-center w-11 h-11 rounded-2xl border border-white bg-white shadow-sm active:scale-95 transition-all"
                      title="Sound & Card Settings"
                    >
                      <Volume2 size={18} className="text-slate-500" />
                    </button>
                    <motion.button
                      onClick={() => { setIsQuickAddOpen(true); setShowQuickMenu(false); }}
                      whileTap={{ scale: 0.88 }}
                      className="relative w-11 h-11 bg-indigo-600 text-white rounded-full shadow-lg shadow-indigo-300/50 flex items-center justify-center"
                    >
                      <Plus size={20} strokeWidth={2.5} />
                      {pendingWordCount > 0 && (
                        <span className="absolute -top-1 -right-1 bg-rose-500 text-white text-[9px] font-black rounded-full w-5 h-5 flex items-center justify-center border-2 border-white">
                          {pendingWordCount}
                        </span>
                      )}
                    </motion.button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Stats follow the control buttons in normal flow, avoiding overlap. */}
            <div className="flex w-full justify-end pt-1 pointer-events-auto">
            {!dataLoading && cards.length > 0 && (
              <div className="flex items-center justify-end gap-1.5 min-w-0">
                <button onClick={showReviewsHint} className="whitespace-nowrap text-[9px] font-black text-slate-400 tabular-nums active:scale-95">🔁 {reviewsToday}/{REVIEW_TARGET}</button>
                <button onClick={showStillLearningHint} className="whitespace-nowrap text-[9px] font-black text-slate-400 tabular-nums active:scale-95">📋 {stillLearningCount}</button>
                <button onClick={showMasteredHint} className={`whitespace-nowrap text-[9px] font-black tabular-nums active:scale-95 ${masteredToday >= MASTERED_GOAL ? "text-emerald-500" : "text-slate-400"}`}>🎯 {masteredToday}/{MASTERED_GOAL}</button>
              </div>
            )}
            </div>
            {/* Connection status only; weak-word actions live under Quick Actions/Cards. */}
          {(!isOnline || (isOnline && justSyncedCount != null)) && (
            <div className="flex w-full items-center justify-end gap-1.5 min-w-0 pointer-events-auto">
              {!isOnline && (
                <div className="inline-flex items-center gap-1 whitespace-nowrap text-[9px] font-black text-slate-500 uppercase">
                  <WifiOff size={11} className="shrink-0" />
                  Offline{pendingSyncCount > 0 ? ` · ${pendingSyncCount}` : ""}
                </div>
              )}
              {isOnline && justSyncedCount != null && (
                <div className="inline-flex items-center gap-1 whitespace-nowrap text-[9px] font-black text-emerald-500 uppercase">
                  <Check size={11} className="shrink-0" /> Synced
                </div>
              )}
            </div>
          )}
          </div>

        </div>

        {showMobileInsights && (
          <div className="md:hidden fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/40 px-5" onClick={() => setShowMobileInsights(false)}>
            <div role="dialog" aria-modal="true" aria-label="Learning Insights" className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl text-sm text-slate-600" onClick={(e) => e.stopPropagation()}>
              <div className="mb-4 flex items-center justify-between"><span className="font-black text-slate-800">Learning Insights</span><button type="button" aria-label="Close insights" onClick={() => setShowMobileInsights(false)}><X size={20} /></button></div>
              <div className="space-y-2 leading-relaxed">
                <p>Recognition accuracy: {retentionSnapshot.recognition == null ? "No reviews" : `${retentionSnapshot.recognition}%`}</p>
                <p>Recall accuracy: {retentionSnapshot.recall == null ? "No reviews" : `${retentionSnapshot.recall}%`}</p>
                <p>Weak cards (&lt;50% after 3+ attempts): {retentionSnapshot.weak}</p>
                <p>Reviewed cards: {retentionSnapshot.reviewed}</p>
                <p>Last reviewed 7+ days ago: {retentionSnapshot.olderThanWeek}</p>
                <p>7+ day return recall: {!returnRetention ? "Checking / unavailable" : returnRetention.sevenTotal ? `${Math.round(returnRetention.sevenPass / returnRetention.sevenTotal * 100)}% (${returnRetention.sevenTotal} reviews)` : "Not measured yet"}</p>
                <p>30+ day return recall: {!returnRetention ? "Checking / unavailable" : returnRetention.thirtyTotal ? `${Math.round(returnRetention.thirtyPass / returnRetention.thirtyTotal * 100)}% (${returnRetention.thirtyTotal} reviews)` : "Not measured yet"}</p>
                <p className="text-slate-400">Return recall measures reviews of the same word at least 7 or 30 days apart. Earlier study history does not count toward these new measurements.</p>
              </div>
            </div>
          </div>
        )}

        {/* --- 2. DESKTOP NAVIGATION --- */}
        <div className="hidden md:flex relative top-0 w-full z-50 px-8 py-8 items-center justify-between pointer-events-auto">
          {/* Top-right controls — Study Circle + Mode toggle */}
          <div className="absolute right-8 top-8 flex flex-col items-end gap-2">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setLanguage((l) => (l === "jp" ? "en" : "jp"))}
                className={`flex flex-col items-center justify-center gap-1 w-[104px] py-2.5 rounded-2xl border font-black transition-all hover:scale-105 active:scale-95 shadow-sm ${
                  language === "jp"
                    ? "bg-indigo-50 border-indigo-100 text-indigo-600"
                    : "bg-orange-50 border-orange-100 text-orange-600"
                }`}
              >
                <span className="text-lg leading-none">{language === "jp" ? "🇯🇵" : "🇺🇸"}</span>
                <span className="text-[9px] uppercase tracking-widest leading-none whitespace-nowrap">
                  {language === "jp" ? t.recognition : t.recall}
                </span>
              </button>
              <button
                onClick={() => setShowQuickMenu((v) => !v)}
                className="relative flex items-center justify-center w-12 h-12 rounded-2xl border bg-white border-slate-50 shadow-sm hover:scale-105 active:scale-95 transition-all"
                title="More"
              >
                {showQuickMenu ? <X size={20} className="text-slate-500" /> : <Menu size={20} className="text-slate-500" />}
                {!showQuickMenu && (pendingWordCount > 0 || friends.some((f) => f.status === "pending" && !f.isSentByMe)) && (
                  <span className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white text-[9px] font-black rounded-full w-5 h-5 flex items-center justify-center border-2 border-white">
                    {pendingWordCount > 0 ? pendingWordCount : ""}
                  </span>
                )}
              </button>
            </div>
            <AnimatePresence>
              {showQuickMenu && (
                <motion.div
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.15 }}
                  className="flex flex-col items-end gap-3"
                >
                  <button
                    onClick={() => { openMiniPlayer(); setShowQuickMenu(false); }}
                    className="flex items-center justify-center w-12 h-12 rounded-2xl border bg-white border-slate-50 shadow-sm hover:scale-105 active:scale-95 transition-all"
                    title="Pop Out Mini Player"
                  >
                    <ExternalLink size={20} className="text-slate-500" />
                  </button>
                  <button
                    onClick={() => { setIsSocialOpen(true); setShowQuickMenu(false); }}
                    className="relative flex items-center justify-center w-12 h-12 rounded-2xl border bg-white border-slate-50 shadow-sm hover:scale-105 active:scale-95 transition-all"
                  >
                    <span className="text-xl">👥</span>
                    {friends.some((f) => f.status === "pending" && !f.isSentByMe) && (
                      <span className="absolute top-2 right-2 w-2.5 h-2.5 bg-orange-500 rounded-full border-2 border-white" />
                    )}
                  </button>
                  <button
                    type="button" onClick={openHistoryModal} disabled={!canOpenHistory} aria-label={reflexMode ? "Turn off Reflex Mode to open Recently Reviewed" : "Recently Reviewed"}
                    className="flex items-center justify-center w-12 h-12 rounded-2xl border bg-white border-slate-50 shadow-sm hover:scale-105 active:scale-95 transition-all"
                    title={reflexMode ? "Turn off Reflex Mode to open Recently Reviewed" : "Recently Reviewed"}
                  >
                    <History size={20} className="text-slate-500" />
                  </button>
                  <button
                    onClick={() => { setShowQuickSettings(true); setShowQuickMenu(false); }}
                    className="flex items-center justify-center w-12 h-12 rounded-2xl border bg-white border-slate-50 shadow-sm hover:scale-105 active:scale-95 transition-all"
                    title="Sound & Card Settings"
                  >
                    <Volume2 size={20} className="text-slate-500" />
                  </button>
                  <motion.button
                    onClick={() => { setIsQuickAddOpen(true); setShowQuickMenu(false); }}
                    whileTap={{ scale: 0.88 }}
                    className="relative w-12 h-12 bg-indigo-600 text-white rounded-full shadow-lg shadow-indigo-300/50 flex items-center justify-center hover:scale-105 transition-all"
                  >
                    <Plus size={22} strokeWidth={2.5} />
                    {pendingWordCount > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 bg-rose-500 text-white text-[9px] font-black rounded-full w-5 h-5 flex items-center justify-center border-2 border-white">
                        {pendingWordCount}
                      </span>
                    )}
                  </motion.button>
                </motion.div>
              )}
            </AnimatePresence>
            {/* Goal chips — plain text, no box, same row level as the N-level bar in
                the TIGER card to the left (moved out of that card to avoid a 3rd row). */}
            {!dataLoading && cards.length > 0 && (
              <div className="flex items-center gap-3 pr-1">
                <button onClick={showReviewsHint} className="flex items-center gap-1 text-[10px] font-black text-slate-400 tabular-nums hover:text-slate-600 active:scale-95 transition-all">
                  🔁 {reviewsToday}/{REVIEW_TARGET}
                </button>
                <button onClick={showStillLearningHint} className="flex items-center gap-1 text-[10px] font-black text-slate-400 tabular-nums hover:text-slate-600 active:scale-95 transition-all">
                  📋 {stillLearningCount}
                </button>
                <button
                  onClick={showMasteredHint}
                  className={`flex items-center gap-1 text-[10px] font-black tabular-nums active:scale-95 transition-all ${masteredToday >= MASTERED_GOAL ? "text-emerald-500 hover:text-emerald-600" : "text-slate-400 hover:text-slate-600"}`}
                >
                  🎯 {masteredToday}/{MASTERED_GOAL}
                </button>
              </div>
            )}
            {!isOnline && (
              <div className="flex items-center gap-1 pr-1 text-[10px] font-black text-slate-400 uppercase tracking-widest">
                <WifiOff size={11} />
                Offline{pendingSyncCount > 0 ? ` · ${pendingSyncCount}` : ""}
              </div>
            )}
            {isOnline && justSyncedCount != null && (
              <div className="flex items-center gap-1 pr-1 text-[10px] font-black text-emerald-500 uppercase tracking-widest">
                <Check size={11} />
                Synced
              </div>
            )}
          </div>
          <div className="flex items-center gap-6 h-14">
            <Link href="/" className="hover:opacity-80 transition-opacity">
              <Logo className="w-12 h-14" />
            </Link>
            <div className="flex items-center gap-5 bg-white px-6 py-4 rounded-[2rem] border-2 border-slate-50 shadow-xl shadow-slate-200/50 backdrop-blur-md">
              <div className="flex flex-col gap-2 min-w-[220px]">
                <div className="flex justify-between items-center px-1">
                  <span className="text-base font-black uppercase tracking-tighter text-slate-900 italic">
                    {profileName || ""}
                  </span>
                  <div
                    className={`flex items-center gap-2 px-3 py-1 rounded-full border text-[10px] font-black uppercase tracking-widest ${language === "jp" ? "bg-indigo-50 border-indigo-100 text-indigo-600" : "bg-orange-50 border-orange-100 text-orange-600"}`}
                  >
                    <span>{t.mastery}</span>
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  <div className="relative flex-1 h-3 bg-slate-100 rounded-full overflow-hidden shadow-inner">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${masteryPercent}%` }}
                      className={`h-full shadow-[0_0_12px_rgba(0,0,0,0.1)] transition-all duration-1000 ${language === "jp" ? "bg-indigo-500" : "bg-orange-500"}`}
                    />
                  </div>
                  <div className="flex flex-col items-end min-w-[45px]">
                    <span
                      className={`text-sm font-black leading-none ${language === "jp" ? "text-indigo-600" : "text-orange-600"}`}
                    >
                      {masteryPercent}%
                    </span>
                  </div>
                </div>
                {jlptTotal > 0 && (
                  <div className="flex items-center gap-1.5 -mt-0.5">
                    <button
                      onClick={() => setShowJlptBreakdown(true)}
                      className="flex flex-1 items-center gap-2.5 hover:opacity-80 active:scale-95 transition-all"
                    >
                      <div className="flex-1 h-2 rounded-full overflow-hidden flex bg-slate-200">
                        {selectedJlptLevels.length > 0 ? (
                          <>
                            <div className={`h-full ${JLPT_BAR_COLOR[selectedJlptLevels[0]]}`} style={{ width: `${jlptLevelMastery ?? 0}%` }} />
                            <div className={`h-full ${JLPT_BAR_LIGHT_COLOR[selectedJlptLevels[0]]}`} style={{ width: `${100 - (jlptLevelMastery ?? 0)}%` }} />
                          </>
                        ) : (["N5", "N4", "N3", "N2", "N1"] as const).map((level) => {
                          const pct = jlptTaggedTotal > 0 ? (jlptDistribution[level] / jlptTaggedTotal) * 100 : 0;
                          if (pct === 0) return null;
                          return <div key={level} className={JLPT_BAR_COLOR[level]} style={{ width: `${pct}%` }} />;
                        })}
                      </div>
                      <span className={`text-[10px] font-black uppercase tracking-widest whitespace-nowrap ${selectedJlptLevels.length === 1 ? JLPT_BADGE_COLOR[selectedJlptLevels[0]].split(" ")[1] : selectedJlptLevels.length > 1 ? "text-indigo-600" : "text-slate-500"}`}>
                        {jlptFilterLabel
                          ? `${jlptFilterLabel} ${jlptLevelMastery ?? 0}%`
                          : `${dominantJlptLevel} ${jlptTaggedTotal > 0 ? Math.round((jlptDistribution[dominantJlptLevel] / jlptTaggedTotal) * 100) : 0}%`}
                        <span className="opacity-40 font-normal"> ›</span>
                      </span>
                    </button>
                    {selectedJlptLevels.length > 0 && (
                      <button
                        onClick={() => setJlptFilters([])}
                        className="shrink-0 text-[10px] font-black leading-none px-1.5 py-0.5 rounded active:scale-95 transition-all bg-slate-800 text-white"
                      >
                        ×
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        {/* --- 3. MAIN STUDY AREA (PULLED UP FOR MOBILE) --- */}
        <div className="flex-1 w-full flex flex-col items-center justify-start md:justify-center min-h-0 px-4 pt-3 md:pt-0 gap-2 md:gap-12">
          {/* pt-20: This provides a safe "buffer" for the absolute streak 
            on mobile so it doesn't hide under the header. 
        */}
          {/* HUD & ACCURACY STACK - MUST BE RELATIVE */}
          <div className="relative z-10 flex flex-col items-center gap-2 mb-2 md:mb-6 w-full animate-in fade-in slide-in-from-top-2 duration-700">
            {/* --- 1. SESSION STREAK --- */}
            <AnimatePresence>
              {sessionStreak >= 3 && (
                <motion.div
                  initial={{ scale: 0.9, opacity: 0, y: -6 }}
                  animate={{
                    scale: 1,
                    opacity: 1,
                    y: [0, -4, 0],
                    boxShadow: [
                      "0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -2px rgba(0,0,0,0.05)",
                      "0 20px 25px -5px rgba(0,0,0,0.1), 0 10px 10px -5px rgba(0,0,0,0.04)",
                      "0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -2px rgba(0,0,0,0.05)",
                    ],
                  }}
                  exit={{ scale: 0.9, opacity: 0, y: -6 }}
                  transition={{
                    y: { duration: 3.5, repeat: Infinity, ease: "easeInOut" },
                    boxShadow: { duration: 3.5, repeat: Infinity, ease: "easeInOut" },
                    default: { duration: 0.4 },
                  }}
                  className="flex items-center gap-2 bg-white/70 backdrop-blur-sm px-4 py-1.5 rounded-full border border-orange-100"
                >
                  <span className="text-lg">🔥</span>
                  <span className="font-black text-slate-800 tracking-tight text-[11px] uppercase">
                    {sessionStreak} {t.in_a_row}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Daily Goal / Goal Met (Simple, No Background) */}
            <div className="flex flex-col items-center min-h-[32px] justify-center">
              {dailyProgress < DAILY_GOAL || (usableGoal?.confirmed??0)<DAILY_GOAL ? (
                <div className="flex flex-col items-center">
                  <div className="w-24 h-1 bg-slate-200 rounded-full overflow-hidden mb-1.5">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{
                        width: `${(dailyProgress / DAILY_GOAL) * 100}%`,
                      }}
                      className="h-full bg-emerald-500 transition-all duration-500"
                    />
                  </div>
                  <p className="text-[8px] font-black text-slate-400 uppercase tracking-widest leading-none">
                    {t.goal}:{" "}
                    <motion.span
                      key={dailyProgress}
                      initial={{ scale: 1.4, color: "#10b981" }}
                      animate={{ scale: 1, color: "#94a3b8" }}
                      transition={{ duration: 0.3 }}
                      className="inline-block tabular-nums"
                    >
                      {dailyProgress}
                    </motion.span>
                    /{DAILY_GOAL}
                  </p>
                  {(!usableGoal?.verified||usableGoal.pending||!isOnline)&&<span className="text-[9px] text-slate-500">{usableGoal?.pending?"Sync pending":!isOnline?"Offline":"Checking…"}</span>}
                </div>
              ) : (
                /* --- MINIMALIST STATUS --- */
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="flex items-center gap-2 py-1"
                >
                  {/* Minimalist Pulsing Dot */}
                  <div className="relative w-1.5 h-1.5">
                    <div className="absolute inset-0 bg-emerald-500 rounded-full animate-ping opacity-25" />
                    <div className="relative w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  </div>

                  {/* Clean Typography */}
                  <p className="text-[9px] font-black text-slate-400 uppercase tracking-[0.25em] leading-none">
                    {t.daily_goal_met}
                  </p>
                </motion.div>
              )}
            </div>

            {/* Performance metrics on the first row; learning stage below, centered.
                Keep the status visible even before recent-review history loads. */}
            {!dataLoading && cards.length > 0 && currentCard && (
              <div className="flex w-full flex-col items-center gap-1.5 text-[10px] font-black text-slate-400 text-center">
                <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1">
                  <span className="whitespace-nowrap">
                    {currentCard.scores?.[language === "jp" ? "jp_to_en" : "en_to_jp"]?.percent || 0}% {t.accuracy}
                  </span>
                  {user?.id && historyScopeRef.current !== null && historyScopeRef.current.account === user.id &&
                    historyScopeRef.current.cardId === currentCard.id && historyScopeRef.current.direction === currentReviewDirection && (
                    recentCardReviews !== null && recentCardReviews.account === user.id && recentCardReviews.cardId === currentCard.id &&
                    recentCardReviews.direction === currentReviewDirection ? (
                    <button type="button" className="inline-flex items-center gap-1" onClick={()=>setRecentReviewVersion(v=>v+1)}
                      aria-label={`Refresh recent reviews. ${recentCardReviews.fresh?"Last confirmed":"Known"} ${recentCardReviews.results.length} reviews, oldest to newest: ${recentCardReviews.results.map(p => p ? "correct" : "incorrect").join(", ") || "none"}${recentCardReviews.pending?". Local reviews awaiting server verification.":""}`}
                      title={`${recentCardReviews.fresh?"Last 10 confirmed reviews":"Known recent reviews"}${recentCardReviews.pending?" · awaiting server verification":""} · green correct, red incorrect · tap to refresh`}>
                      {Array.from({ length: 10 }, (_, i) => {
                        const result = recentCardReviews.results[i];
                        return <span key={i} aria-hidden="true"
                          className={`h-1.5 w-1.5 sm:h-2 sm:w-2 shrink-0 rounded-full ${result === undefined ? "bg-slate-200" : result ? "bg-emerald-500" : "bg-rose-500"}`} />;
                      })}
                      {!recentCardReviews.fresh && <span className="text-[9px] text-slate-500">{recentCardReviews.pending?"Pending":"Known"}</span>}
                    </button>
                    ) : <button type="button" className="text-[10px] font-bold text-indigo-600" onClick={()=>setRecentReviewVersion(v=>v+1)}
                      aria-label="Refresh recent review history" title="Recent review history not yet available; tap to retry">Retry history</button>
                  )}
                  {!!currentCard.reflex_attempts && (
                    <span className="font-black text-amber-500 whitespace-nowrap">
                      ⚡{((currentCard.reflex_time_total_ms ?? 0) / currentCard.reflex_attempts / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>
                <span
                  className={`inline-flex shrink-0 items-center rounded-full border px-3 py-1 text-xs leading-tight font-black uppercase tracking-wide ${LEARNING_STATUS_STYLE[getCardLearningStatus(currentCard)]}`}
                  title="Overall learning status based on Recognition and Recall"
                >
                  {LEARNING_STATUS_LABEL[getCardLearningStatus(currentCard)]}
                </span>
              </div>
            )}
          </div>

          {/* --- 3b. CARD ANCHOR (Locked Position) --- */}
          <div className="w-full flex-1 flex flex-col justify-center items-center relative min-h-0 pt-2 md:pt-0 max-md:-translate-y-6">
            <div className="w-full flex justify-center relative">
              {/* THE "LOCKED" BOX: 
        1. 'aspect-[3/4]' + 'w-full' + 'max-w-...' creates the same shape on all screens.
        2. 'overflow-hidden' + 'rounded-[2.5rem]' is the "Cookie Cutter" that 
           clips the CoachMarks so they can't be longer than the card.
    */}
              <div className="relative isolate bg-transparent w-full max-w-[80vw] sm:max-w-[360px] aspect-[3/4] max-h-[min(380px,calc(100dvh-360px))] rounded-[2.5rem]">
                {/* --- COACHMARKS OVERLAY --- */}
                <AnimatePresence>
                  {showHints && !dataLoading && <CoachMarks />}
                </AnimatePresence>
                {/* SWIPE FEEDBACK OVERLAY */}
                <AnimatePresence>
                  {swipeFeedback && (
                    <motion.div
                      initial={{ opacity: 0, scale: 0.92 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.14, ease: "easeOut" }}
                      className="absolute inset-x-0 top-4 z-[100] flex justify-center pointer-events-none"
                    >
                      <div
                        className={`px-6 py-3 rounded-full font-black text-2xl shadow-2xl border-2 flex items-center gap-2 ${
                          swipeFeedback.isPass
                            ? "bg-emerald-500 text-white border-emerald-400"
                            : "bg-rose-500 text-white border-rose-400"
                        }`}
                      >
                        <span>{swipeFeedback.percent}%</span>
                        {swipeFeedback.reflexMs != null && (
                          <span className="flex items-center gap-1 text-sm font-bold opacity-90">
                            <Zap size={15} fill="currentColor" />
                            {(swipeFeedback.reflexMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
                {/* Flashcard Logic */}
                {(dataLoading && !hasLoadedOnce && cards.length === 0) ||
                aiLoading ? (
                  <div className="relative w-full h-full">
                    {/* Card stack depth */}
                    <div className="absolute inset-0 rounded-[2.5rem] bg-indigo-100/50 translate-y-3 scale-[0.96]" />
                    <div className="absolute inset-0 rounded-[2.5rem] bg-indigo-50/80 translate-y-1.5 scale-[0.98]" />
                    {/* Main card */}
                    <div className="relative w-full h-full bg-white rounded-[2.5rem] overflow-hidden flex flex-col items-center justify-center gap-5 shadow-sm">
                      {/* Shimmer sweep */}
                      <motion.div
                        className="absolute inset-0 bg-gradient-to-r from-transparent via-slate-50/80 to-transparent pointer-events-none"
                        animate={{ x: ["-100%", "200%"] }}
                        transition={{ duration: 1.6, repeat: Infinity, ease: "linear", repeatDelay: 0.4 }}
                      />
                      {/* Skeleton character block */}
                      <div className="w-24 h-24 rounded-3xl bg-slate-100" />
                      {/* Skeleton label lines */}
                      <div className="flex flex-col items-center gap-2">
                        <div className="w-20 h-3 rounded-full bg-slate-100" />
                        <div className="w-14 h-2 rounded-full bg-slate-100/70" />
                      </div>
                      <p className="text-[9px] font-black uppercase tracking-[0.25em] text-slate-300 mt-2 z-10">
                        {aiLoading ? "Syncing card" : "Loading deck"}
                      </p>
                    </div>
                  </div>
                ) : cards.length > 0 && currentCard ? (
                  <Flashcard
                    key={currentCard.id}
                    card={currentCard}
                    language={language}
                    userId={user?.id || ""}
                    onSwipe={onSwipe}
                    autoPlayJp={active && autoPlayJp && hasInteracted.current}
                    autoPlayEn={active && autoPlayEn && hasInteracted.current}
                    sfxEnabled={sfxEnabled}
                    isFlipped={isFlipped}
                    onFlip={value => { setIsFlipped(value); }}
                    audioPulse={audioPulse}
                    isPriority={!!currentCard.is_priority}
                    onTogglePriority={() => togglePriority(currentCard)}
                    onMnemonicGenerated={handleMnemonicGenerated}
                  />
                ) : !dataLoading && cards.length === 0 && hasLoadedOnce ? (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-white rounded-[2.5rem] border-2 border-dashed border-slate-200 p-8 text-center">
                    <div className="text-4xl mb-3">📭</div>
                    <h3 className="text-slate-800 font-black text-lg mb-1 italic uppercase leading-none">
                      {t.empty_deck}
                    </h3>
                    <Link
                      href="/stats"
                      className="text-white font-black bg-indigo-600 px-6 py-3 rounded-xl shadow-lg uppercase text-[10px] mt-4"
                    >
                      {t.get_started}
                    </Link>
                  </div>
                ) : (
                  <div className="w-full h-full bg-white rounded-[2.5rem] border-4 border-dashed border-slate-200 flex flex-col items-center justify-center animate-pulse">
                    <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mb-3" />
                    <p className="text-slate-400 font-bold uppercase tracking-widest text-[10px]">
                      {t.syncing_deck}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* --- 4. BOTTOM BUTTONS (LOWERED) --- */}
        {/* Wrapper always renders when there's a card so the card anchor above never shifts. */}
        {!dataLoading && cards.length > 0 && currentCard && (() => {
          const isNewCard = (currentCard.scores?.jp_to_en?.total ?? 0) === 0 && (currentCard.scores?.en_to_jp?.total ?? 0) === 0;
          const showButtons = !swipeOnly || isNewCard;
          return (
          <div className="w-full flex justify-center pt-4 pb-24 md:pb-16 lg:pb-24">
            {/* pb-28: Clears fixed BottomNav (h-14) + home bar on mobile.
              md:pb-16: Standard desktop height (BottomNav is hidden on md+).
              lg:pb-24: Extra breathing room for larger MacBook screens.
              The outer div always reserves this space so the card stays centered
              regardless of whether buttons are visible.
          */}
            {showButtons && (
            <div className="w-full max-w-md flex flex-col gap-3 px-6 mb-safe">
            {isNewCard && (
              <button
                onClick={handleAlreadyKnow}
                className="w-full py-2.5 bg-transparent text-slate-400 rounded-xl font-bold uppercase text-[9px] tracking-widest border border-dashed border-slate-200 active:scale-95 transition-all"
              >
                {t.already_know}
              </button>
            )}
            {!swipeOnly && (
            <div className="flex gap-4">
              <button
                onTouchStart={() => navigator.vibrate?.([30, 60, 30])}
                onClick={() => handleScore(false)}
                className="flex-1 py-4 md:py-5 bg-rose-50 text-rose-600 rounded-2xl font-black border-b-4 border-rose-200 active:border-b-0 active:translate-y-1 transition-all uppercase text-[10px] tracking-widest"
              >
                ✕ {t.fail}
              </button>
              <button
                onTouchStart={() => navigator.vibrate?.([80])}
                onClick={() => handleScore(true)}
                className="flex-1 py-4 md:py-5 bg-emerald-500 text-white rounded-2xl font-black border-b-4 border-emerald-700 active:border-b-0 active:translate-y-1 transition-all uppercase text-[10px] tracking-widest"
              >
                ✓ {t.pass}
              </button>
            </div>
            )}
            </div>
            )}
          </div>
          );
        })()}

        {/* Keyboard Legend */}
        <div className="hidden md:flex fixed bottom-8 w-full justify-center pointer-events-none z-0">
          <div className="bg-white/80 backdrop-blur-sm px-4 py-2 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-6">
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1">
                <kbd className="px-2 py-1 bg-slate-100 border-b-2 border-slate-300 rounded text-[10px] font-black text-slate-500">
                  SPACE
                </kbd>
                <span className="text-[10px] font-bold text-slate-300 uppercase">
                  or
                </span>
                <kbd className="px-2 py-1 bg-slate-100 border-b-2 border-slate-300 rounded text-[10px] font-black text-slate-500">
                  ↑
                </kbd>
              </div>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                {t.flip_control}
              </span>
            </div>
            <div className="w-[1px] h-3 bg-slate-200" />
            <div className="flex items-center gap-2">
              <kbd className="px-2 py-1 bg-slate-100 border-b-2 border-slate-300 rounded text-[10px] font-black text-slate-500 italic">
                ENTER
              </kbd>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                🔊
              </span>
            </div>
            <div className="w-[1px] h-3 bg-slate-200" />
            <div className="flex items-center gap-2">
              <div className="flex gap-1">
                <kbd className="px-1.5 py-1 min-w-[1.5rem] flex justify-center bg-slate-100 border-b-2 border-slate-300 rounded text-[10px] font-black text-slate-500">
                  ←
                </kbd>
                <kbd className="px-1.5 py-1 min-w-[1.5rem] flex justify-center bg-slate-100 border-b-2 border-slate-300 rounded text-[10px] font-black text-slate-500">
                  →
                </kbd>
              </div>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                {t.score}
              </span>
            </div>
          </div>
        </div>
      </main>
      <SocialToast
        toast={socialToast}
        onTap={() => setIsSocialOpen(true)}
        onDismiss={dismissSocialToast}
      />
      {!activeCelebration && <BadgeToast queue={badgeQueue} onAdvance={() => setBadgeQueue((prev) => prev.slice(1))} />}
      {/* 2. Move AnimatePresence here, now it's a sibling to <main> */}
      <AnimatePresence>
        {isSocialOpen && profileName && user?.id && (
          <SocialDock
            userId={user.id}
            username={profileName}
            myStreak={streak}
            myAvatar={profileAvatar}
            referralCode={referralCode}
            friends={friends}
            onClose={() => setIsSocialOpen(false)}
            fetchFriends={fetchFriends}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {active && showQuiz && user?.id && (
          <SentenceQuiz userId={user.id} isAdmin={isAdmin} onClose={() => setShowQuiz(false)} />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {active && showListeningQuiz && user?.id && (
          <ListeningQuiz userId={user.id} isAdmin={isAdmin} onClose={() => setShowListeningQuiz(false)} />
        )}
      </AnimatePresence>
      {user?.id && defaultDeckId && (
        <AddWordsSheet
          userId={user.id}
          deckId={defaultDeckId}
          isAdmin={isAdmin}
          blocklist={blocklist}
          open={isQuickAddOpen}
          onClose={() => setIsQuickAddOpen(false)}
          onAdded={()=>{signalStudyDeckMutation(user.id);void fetchInitialData(true);}}
          onQueueCountChange={setPendingWordCount}
        />
      )}

      {/* The same queue handles reviewed/mastered/streak/JLPT celebrations.
          Never mount two full-screen celebration dialogs simultaneously. */}
      <AchievementCelebration
        achievement={activeCelebration?.kind !== "remembered" ? activeCelebration : null}
        onContinue={dismissCelebration}
      />

      {/* Session Recap Modal */}
      <AnimatePresence>
        {showRecap && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[300] bg-slate-900/95 backdrop-blur-md flex flex-col items-center justify-center p-6"
          >
            <motion.div
              initial={{ scale: 0.85, opacity: 0, y: 40 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0 }}
              transition={{ type: "spring", stiffness: 300, damping: 26 }}
              className="bg-white rounded-[2.5rem] w-full max-w-sm p-8 flex flex-col items-center gap-6 shadow-2xl"
            >
              <motion.div
                initial={{ scale: 0, rotate: -30 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: "spring", stiffness: 400, damping: 14, delay: 0.15 }}
                className="text-6xl"
              >
                🎯
              </motion.div>

              <div className="text-center">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">You Remembered 10 Cards Today!</p>
                <p className="text-3xl font-black text-slate-900 mt-1 italic">
                  Great Work!
                </p>
              </div>

              <div className="w-full rounded-2xl bg-orange-50 border border-orange-100 px-4 py-3 text-center">
                <p className="text-xl font-black text-orange-600 tabular-nums">
                  🔥 {goalStreak > 0 ? `${goalStreak} Day Streak` : previewStreak != null ? `${previewStreak} Day Streak` : streakSyncing ? "Goal reached!" : streak > 0 ? `${streak} Day Streak` : "Daily Streak"}
                </p>
                <p className="text-[10px] font-bold text-orange-500 mt-1">
                  {goalStreak > 0 ? "Today's goal confirmed!" : streakSyncFailed ? "Estimated streak — sync pending. Tap Retry streak sync" : previewStreak != null ? `${previewIncrement ? "+1 day earned locally · " : ""}Syncing to cloud…` : streakSyncing ? "10 Passes completed — syncing your streak…" : "Your last confirmed streak"}
                </p>
              </div>

              {streakSyncFailed && (
                <button
                  type="button"
                  onClick={() => {
                    if (streakSyncing) return;
                    setStreakSyncing(true);
                    setStreakSyncFailed(false);
                    void updateStreak().then(newStreak => {
                      if (newStreak == null) {
                        setStreakSyncFailed(true);
                        return;
                      }
                      setGoalStreak(newStreak);
                      setPreviewStreak(null);
                      streakRequestDay.current = singaporeDay();
                    }).catch(error => {
                      console.error("Streak retry failed:", error);
                      setStreakSyncFailed(true);
                    }).finally(() => setStreakSyncing(false));
                  }}
                  className="text-xs font-black text-orange-600 underline underline-offset-4"
                >
                  Retry streak sync
                </button>
              )}

              <div className="w-full grid grid-cols-3 gap-3">
                <div className="bg-slate-50 rounded-2xl p-3 text-center">
                  <p className="text-2xl font-black text-indigo-600 tabular-nums">{recapAnimCards}</p>
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mt-0.5">Cards</p>
                </div>
                <div className="bg-slate-50 rounded-2xl p-3 text-center">
                  <p className="text-2xl font-black text-emerald-600 tabular-nums">{recapAnimAccuracy}%</p>
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mt-0.5">Accuracy</p>
                </div>
                <div className="bg-slate-50 rounded-2xl p-3 text-center">
                  <p className="text-2xl font-black text-amber-500 tabular-nums">{recapAnimMastered}</p>
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mt-0.5">Mastered</p>
                </div>
              </div>

              <div className="w-full flex flex-col gap-3">
                {/* The recap opens before the async streak update. Never hide
                    Share while goalStreak is still 0/loading: the share image
                    endpoint reads the authoritative streak from the profile. */}
                <ShareButton
                  params={{
                    kind: "streak",
                    requireToday: 1, // Recap sharing waits for the server to confirm today's streak.
                    cards: sessionCards,
                    accuracy: sessionCards > 0 ? Math.round((sessionPass / sessionCards) * 100) : 0,
                  }}
                  caption={
                    goalStreak > 0
                      ? STREAK_MILESTONES.includes(goalStreak)
                        ? `🏆 I just hit a ${goalStreak}-day streak learning Japanese on FlashKado! Join me:`
                        : `🔥 Day ${goalStreak} of learning Japanese on FlashKado! Join me:`
                      : "🎯 I remembered 10 cards today on FlashKado! Join me:"
                  }
                  className="bg-indigo-600 text-white shadow-lg shadow-indigo-200"
                />
                <button
                  onClick={dismissCelebration}
                  className="w-full bg-slate-900 text-white py-4 rounded-2xl font-black text-[10px] uppercase tracking-widest active:scale-95 transition-all"
                >
                  Continue
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showJlptBreakdown && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[210] bg-black/20"
              onClick={() => setShowJlptBreakdown(false)}
            />
            <motion.div
              initial={{ y: 60, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 60, opacity: 0 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[211] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border-t sm:border border-slate-100 p-6 w-full sm:max-w-sm max-h-[85dvh] overflow-y-auto overscroll-contain"
              style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
            >
              <div className="flex items-center justify-between mb-1.5">
                <p className="text-slate-800 font-black text-sm uppercase tracking-tight">{t.by_level}</p>
                <button onClick={() => setShowJlptBreakdown(false)} className="text-slate-300 hover:text-slate-500">✕</button>
              </div>
              <p className="text-slate-800 font-black text-sm uppercase tracking-tight mb-1.5">
                Level{statusFilters.length > 0 ? " (unavailable with Focus)" : ""}
              </p>
              <p className="text-[10px] font-bold text-slate-400 mb-4 leading-relaxed">
                Tap levels to filter what you study — pick as many as you like. Bars below show your mastery of each level; the number on the right is how many cards you have.
              </p>
              <div className={statusFilters.length > 0 ? "opacity-40 pointer-events-none" : ""}>
                {/* Filter chips */}
                <div className="flex gap-2 mb-5 flex-wrap">
                  {(["All", "N5", "N4", "N3", "N2", "N1"] as const).map((lvl) => {
                    const isAll = lvl === "All";
                    const isActive = isAll ? selectedJlptLevels.length === 0 : jlptFilters.includes(lvl);
                    return (
                      <button
                        key={lvl}
                        onClick={() => {
                          if (isAll) {
                            setJlptFilters([]);
                            setJlptFilterToast("Studying all levels");
                            setTimeout(() => setJlptFilterToast(null), 2200);
                            return;
                          }
                          const next = jlptFilters.includes(lvl)
                            ? jlptFilters.filter((l) => l !== lvl)
                            : [...jlptFilters, lvl];
                          setJlptFilters(next);
                          setJlptFilterToast(next.length === 0 ? "Studying all levels" : `Now studying ${next.join(", ")}`);
                          setTimeout(() => setJlptFilterToast(null), 2200);
                        }}
                        className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all active:scale-95 ${
                          isActive
                            ? isAll
                              ? "bg-slate-800 text-white border-slate-800"
                              : `${JLPT_BAR_COLOR[lvl]} text-white border-transparent`
                            : isAll
                              ? "bg-slate-50 text-slate-500 border-slate-200"
                              : JLPT_BADGE_COLOR[lvl]
                        }`}
                      >
                        {lvl}
                      </button>
                    );
                  })}
                </div>
                <div className="space-y-3 mb-5">
                  {(["N5", "N4", "N3", "N2", "N1"] as const).map((level) => {
                    const count = jlptDistribution[level];
                    const mastery = jlptLevelMasteryAll[level];
                    return (
                      <div key={level} className="flex items-center gap-3">
                        <span className={`shrink-0 w-9 text-[10px] px-1.5 py-0.5 rounded-md border font-black text-center uppercase tracking-tighter ${JLPT_BADGE_COLOR[level]}`}>
                          {level}
                        </span>
                        <div className="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden">
                          <div className={`h-full rounded-full ${JLPT_BAR_COLOR[level]}`} style={{ width: `${mastery}%` }} />
                        </div>
                        <span className="shrink-0 w-14 text-right text-xs font-black text-slate-600">
                          {count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="h-px bg-slate-100 -mx-6 mb-4" />
              <p className="text-slate-800 font-black text-sm uppercase tracking-tight mb-1.5">Part of Speech</p>
              <p className="text-[10px] font-bold text-slate-400 mb-3 leading-relaxed">
                Narrow it further — pick as many as you like. Each pill fills left to right by how well you&apos;ve mastered that tag.
              </p>
              <div className="flex gap-2 flex-wrap">
                {(["All", ...FILTERABLE_PARTS_OF_SPEECH] as const).map((pos) => {
                  const isAll = pos === "All";
                  const isActive = isAll ? selectedPos.length === 0 : posFilters.includes(pos);
                  const mastery = isAll ? 0 : posMasteryAll[pos];
                  return (
                    <button
                      key={pos}
                      onClick={() => {
                        if (isAll) {
                          setPosFilters([]);
                          setJlptFilterToast("Studying all parts of speech");
                          setTimeout(() => setJlptFilterToast(null), 2200);
                          return;
                        }
                        const next = posFilters.includes(pos)
                          ? posFilters.filter((p) => p !== pos)
                          : [...posFilters, pos];
                        setPosFilters(next);
                        setJlptFilterToast(next.length === 0 ? "Studying all parts of speech" : `Now studying: ${next.join(", ")}`);
                        setTimeout(() => setJlptFilterToast(null), 2200);
                      }}
                      className={`relative overflow-hidden px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all active:scale-95 ${
                        isAll
                          ? isActive
                            ? "bg-slate-800 text-white border-slate-800"
                            : "bg-slate-50 text-slate-500 border-slate-200"
                          : `bg-slate-50 text-slate-600 ${isActive ? "border-indigo-600 ring-2 ring-indigo-600 ring-offset-1" : "border-slate-200"}`
                      }`}
                    >
                      {!isAll && (
                        <span
                          aria-hidden
                          className="absolute inset-y-0 left-0 bg-indigo-200"
                          style={{ width: `${mastery}%` }}
                        />
                      )}
                      <span className="relative">{pos}{!isAll ? ` · ${mastery}%` : ""}</span>
                    </button>
                  );
                })}
              </div>

              <div className="h-px bg-slate-100 -mx-6 my-4" />
              <CardMetadataFilters cardType={cardTypeFilter} onCardTypeChange={setCardTypeFilter} selectedTags={situationFilters} onTagsChange={setSituationFilters} tags={availableTags} />
              <button className="w-full bg-indigo-50 text-indigo-700 rounded-xl p-3 mb-3 font-bold" onClick={()=>{setShowJlptBreakdown(false);setShowSourceStudy(true);}}>Situations</button>
              <p className="text-slate-800 font-black text-sm uppercase tracking-tight mb-2">Last reviewed</p>
              <div className="flex gap-2 flex-wrap mb-5">
                {["All time","This week","Last week","2 weeks ago","3 weeks ago","4 weeks ago","Never reviewed"].map((label,i)=>{
                  const value=i===0?null:i===6?-1:i-1;
                  return <button key={label} onClick={()=>{setDateAnchor(Date.now());setReviewWeek(value);}} className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all ${reviewWeek===value?"bg-indigo-600 text-white border-indigo-600":"bg-slate-50 text-slate-500 border-slate-200"}`}>{label}</button>;
                })}
              </div>
              <p className="text-slate-800 font-black text-sm uppercase tracking-tight mb-1.5">Focus</p>
              <p className="text-[10px] font-bold text-slate-400 mb-3 leading-relaxed">
                Drill a trouble list instead of a level — overrides N-level while active.
              </p>
              <div className="flex gap-2 mb-5 flex-wrap">
                {([
                  ["leech", "Leech"],
                  ["strugglingToday", "Struggling Today"],
                  ["slowReflex", "Slow Reflex"],
                ] as const).map(([key, label]) => {
                  const isActive = statusFilters.includes(key);
                  return (
                    <button
                      key={key}
                      onClick={() => {
                        toggleStatusFilter(key);
                        setJlptFilterToast(isActive ? "Focus filter off" : `Now studying: ${label}`);
                        setTimeout(() => setJlptFilterToast(null), 2200);
                      }}
                      className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest border transition-all active:scale-95 ${
                        isActive ? "bg-amber-500 text-white border-amber-500" : "bg-slate-50 text-slate-500 border-slate-200"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* History Modal — last 20 reviewed words, rolling + deduped by construction */}
      {showHistoryModal && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[220] bg-black/20"
              onClick={closeHistoryModal}
            />
            <motion.div
              initial={{ y: 60, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 60, opacity: 0 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[221] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border-t sm:border border-slate-100 p-6 w-full sm:max-w-sm max-h-[80dvh] min-h-[min(22rem,65dvh)] flex flex-col"
              style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
              role="dialog" aria-modal="true" aria-label={peekCardId ? "Reviewed word" : "Recently Reviewed"}
              onKeyDown={e => {
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (peekCardId) setPeekCardId(null); else closeHistoryModal(); }
                if (e.key !== "Tab") return;
                const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex="0"]')).filter(el => !el.closest("[inert]") && el.getClientRects().length > 0);
                if (!controls.length) return;
                const first = controls[0], last = controls[controls.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
              }}
            >
              <div inert={!!peekCardId} className="flex min-h-0 flex-1 flex-col" style={{visibility:peekCardId ? "hidden" : "visible"}}>
              <div className="flex items-center justify-between mb-4 shrink-0">
                <div className="flex items-center gap-2">
                  <History size={16} className="text-slate-400" />
                  <p className="text-slate-800 font-black text-sm uppercase tracking-tight">Recently Reviewed</p>
                </div>
                <button type="button" ref={historyCloseRef} onClick={closeHistoryModal} aria-label="Back to study" className="text-slate-300 hover:text-slate-500">✕</button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-2 -mx-1 px-1">
                {historyList.length === 0 ? (
                  <p className="text-center text-slate-400 text-xs font-bold py-8">
                    No reviews yet — flip a few cards first!
                  </p>
                ) : (
                  historyList.map((c) => {
                    const pct = cardOverallPercent(c);
                    return (
                      <div
                        key={c.id}
                        className="flex items-center justify-between gap-3 bg-slate-50 rounded-2xl px-4 py-3"
                      >
                        <button type="button" aria-label={"Quick peek " + c.japanese} onClick={e => { peekReturnRef.current = e.currentTarget; setPeekCardId(c.id); }} className="min-w-0 flex-1 text-left">
                          <span className="flex items-center gap-1.5">
                            <span className="font-black text-slate-800 text-sm truncate">{c.japanese}</span>
                            {c.jlpt_level && (
                              <span className={`shrink-0 text-[9px] font-black px-1.5 py-0.5 rounded-md border uppercase tracking-tighter ${JLPT_BADGE_COLOR[c.jlpt_level]}`}>
                                {c.jlpt_level}
                              </span>
                            )}
                          </span>
                          <span className="block text-slate-400 text-[11px] font-medium truncate">
                            {c.reading} • {c.english}
                          </span>
                        </button>
                        <div className="shrink-0 flex items-center gap-2">
                          <span
                            className={`text-[10px] font-black px-2 py-1 rounded-full ${
                              pct >= 70
                                ? "bg-emerald-100 text-emerald-700"
                                : pct >= 40
                                  ? "bg-amber-100 text-amber-700"
                                  : "bg-rose-100 text-rose-700"
                            }`}
                          >
                            {pct}%
                          </span>
                          <button
                            onClick={() => togglePriority(c)}
                            className="p-1.5 rounded-full hover:bg-amber-100 active:scale-90 transition-all"
                            title={c.is_priority ? "Remove from Priority" : "Add to Priority"}
                          >
                            <Star
                              size={16}
                              className={c.is_priority ? "text-amber-500" : "text-slate-300"}
                              fill={c.is_priority ? "currentColor" : "none"}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              </div>
              {peekCardId && <section className="absolute inset-0 flex flex-col rounded-t-3xl sm:rounded-3xl bg-white p-6 overflow-y-auto" aria-label="Read-only word details">
                <div className="flex items-center justify-between gap-2">
                  <button type="button" ref={peekBackRef} onClick={()=>setPeekCardId(null)} className="text-xs font-bold text-indigo-700">← Back to history</button>
                  <button type="button" onClick={closeHistoryModal} className="text-xs font-bold text-indigo-700">Back to study</button>
                </div>
                {historyPeek ? <div className="mt-5 space-y-4 text-slate-700">
                  <div><p lang="ja" className="text-2xl font-black text-slate-900">{historyPeek.japanese}</p><p lang="ja" className="text-sm text-indigo-700">{historyPeek.reading}</p><p className="mt-2 font-semibold">{historyPeek.english}</p></div>
                  {historyPeek.partOfSpeech && <p className="text-xs text-slate-500">{historyPeek.partOfSpeech}</p>}
                  {historyPeek.exampleSentence && <div className="space-y-2 rounded-xl bg-slate-50 p-3"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">Example</p><p lang="ja" className="font-semibold">{historyPeek.exampleSentence.jp}</p><p className="text-sm">{historyPeek.exampleSentence.en}</p>{historyPeek.exampleSentence.note && <p className="text-xs">{historyPeek.exampleSentence.note}</p>}</div>}
                </div> : <p role="status" className="mt-5 text-sm text-slate-500">This card is no longer available.</p>}
                <p className="mt-4 text-xs text-slate-500">Quick peek only. Your Study card and review score stay unchanged.</p>
              </section>}
            </motion.div>
          </>
      )}

      {/* Quick Settings Modal — sound/card-behavior toggles only (not the whole
          Settings page), reachable from this page's own menu so they don't require
          navigating away mid-session. Same 4 toggles and copy as the "Audio
          Preferences" block on /stats, writing to the same profiles columns. */}
      <AnimatePresence>
        {showQuickSettings && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[220] bg-black/20"
              onClick={() => setShowQuickSettings(false)}
            />
            <motion.div
              initial={{ y: 60, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 60, opacity: 0 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[221] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border-t sm:border border-slate-100 p-6 w-full sm:max-w-sm max-h-[80vh] flex flex-col"
              style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
            >
              <div className="flex items-center justify-between mb-4 shrink-0">
                <div className="flex items-center gap-2">
                  <Volume2 size={16} className="text-slate-400" />
                  <p className="text-slate-800 font-black text-sm uppercase tracking-tight">Sound & Card Settings</p>
                </div>
                <button onClick={() => setShowQuickSettings(false)} className="text-slate-300 hover:text-slate-500">✕</button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-3 -mx-1 px-1">
                <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  <div>
                    <p className="text-sm font-bold text-slate-700">{t.auto_play_jp}</p>
                    <p className="text-[10px] text-slate-500 font-medium leading-tight">{t.audio_desc_jp}</p>
                  </div>
                  <button
                    onClick={() => updateStudyPref("auto_play_jp", !autoPlayJp)}
                    className={`w-12 h-6 rounded-full transition-all relative shrink-0 ${autoPlayJp ? "bg-indigo-600" : "bg-slate-300"}`}
                  >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all shadow-sm ${autoPlayJp ? "left-7" : "left-1"}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  <div>
                    <p className="text-sm font-bold text-slate-700">{t.auto_play_en}</p>
                    <p className="text-[10px] text-slate-500 font-medium leading-tight">{t.audio_desc_en}</p>
                  </div>
                  <button
                    onClick={() => updateStudyPref("auto_play_en", !autoPlayEn)}
                    className={`w-12 h-6 rounded-full transition-all relative shrink-0 ${autoPlayEn ? "bg-indigo-600" : "bg-slate-300"}`}
                  >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all shadow-sm ${autoPlayEn ? "left-7" : "left-1"}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  <div>
                    <p className="text-sm font-bold text-slate-700">{t.sfx_title}</p>
                    <p className="text-[10px] text-slate-500 font-medium leading-tight">{t.sfx_desc}</p>
                  </div>
                  <button
                    onClick={() => updateStudyPref("sfx_enabled", !sfxEnabled)}
                    className={`w-12 h-6 rounded-full transition-all relative shrink-0 ${sfxEnabled ? "bg-indigo-600" : "bg-slate-300"}`}
                  >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all shadow-sm ${sfxEnabled ? "left-7" : "left-1"}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100">
                  <div>
                    <p className="text-sm font-bold text-slate-700">{t.swipe_only_title}</p>
                    <p className="text-[10px] text-slate-500 font-medium leading-tight">{t.swipe_only_desc}</p>
                  </div>
                  <button
                    onClick={() => updateStudyPref("swipe_only", !swipeOnly)}
                    className={`w-12 h-6 rounded-full transition-all relative shrink-0 ${swipeOnly ? "bg-indigo-600" : "bg-slate-300"}`}
                  >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all shadow-sm ${swipeOnly ? "left-7" : "left-1"}`} />
                  </button>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

    </>
  );
}

{
  /* <div className="w-full flex justify-center relative">
            <div className="w-full max-w-[85vw] sm:max-w-[360px] aspect-[3/4] max-h-[40dvh] sm:max-h-[480px] relative"> */
}
