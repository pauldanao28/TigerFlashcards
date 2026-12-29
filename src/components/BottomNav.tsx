"use client";
import { Suspense, useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { AnimatePresence } from "framer-motion";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Home, BookOpen, ScrollText, BarChart2, X, Gamepad2, Languages, Headphones, PenTool, MonitorPlay, Plus, Users, ArrowRightLeft, Frown } from "lucide-react";
import { useUploadGuard } from "@/context/UploadGuardContext";
import { useAppAlert } from "@/context/AlertContext";
import { useAuth } from "@/context/AuthContext";
import { useFriendsContext } from "@/context/FriendsContext";
import { useIsMiniViewport } from "@/lib/useMiniViewport";
import { supabase } from "@/lib/supabase";
import {WEAK_WORDS_UPDATED} from "@/lib/activityReads";
import {readWeakRescueProgress,flushWeakRescueRounds,invalidateRescueRoundHistory,WEAK_RESCUE_UPDATED} from "@/lib/weakRescueClient";
import {createMutationCoalescer,sgActivityDay} from "@/lib/activityReadCache";
import Logo from "@/components/Logo";
import AddWordsSheet from "@/components/AddWordsSheet";
import { SocialDock } from "@/components/SocialDock";

type Tab = {
  href: string;
  label: string;
  icon?: React.ComponentType<{ size?: number }>;
  kanji?: string;
};

// Sensei moved out of the primary tab bar into the Quick Actions sheet's Pages
// section (see QUICK_ACTION_PAGES below) — the middle slot it used to sit next to
// now opens that sheet instead.
const TABS_BEFORE: Tab[] = [
  { href: "/",        label: "Home",    icon: Home },
  { href: "/study",   label: "Study",   icon: BookOpen },
];
const TABS_AFTER: Tab[] = [
  { href: "/quizzes", label: "Practice", icon: ScrollText },
  { href: "/stats",   label: "Cards", icon: BarChart2 },
];

type QuickAction = {
  href?: string;
  action?: "addCards" | "friends";
  label: string;
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  kanji?: string;
  bg: string;
  color: string;
  // Number badge on the tile's icon, same spot/style as the queue-count badge
  // elsewhere (e.g. SentenceQuiz's own word list icon).
  badgeKey?: "weakWords" | "addCards" | "friends";
};

// The 5 quiz/content modes (each opened via /quizzes?open=... same as every other
// entry point to them in the app) plus Kana Practice — the handful of actions that
// don't already have their own tab (Study/Cards already cover reviewing/browsing).
// Add Cards opens AddWordsSheet in place (via `action`, not `href`) rather than
// navigating to Cards — it must work the same from whichever page the user is on.
const QUICK_ACTIONS: QuickAction[] = [
  { action: "addCards", label: "Add Cards", icon: Plus, bg: "bg-fuchsia-50", color: "text-fuchsia-600", badgeKey: "addCards" },
  { href: "/quizzes?open=translate", label: "Translate", icon: ArrowRightLeft, bg: "bg-lime-50", color: "text-lime-600" },
  { href: "/quizzes?open=weak_words", label: "Weak Words Quiz", icon: Frown, bg: "bg-rose-50", color: "text-rose-600", badgeKey: "weakWords" },
  { href: "/quizzes?open=sentence", label: "Reading Quiz", icon: ScrollText, bg: "bg-indigo-50", color: "text-indigo-600" },
  { href: "/quizzes?open=listening", label: "Listening Quiz", icon: Headphones, bg: "bg-sky-50", color: "text-sky-600" },
  { href: "/quizzes?open=grammar", label: "Grammar Quiz", icon: PenTool, bg: "bg-violet-50", color: "text-violet-600" },
  { href: "/quizzes?open=watch", label: "Watcher", icon: MonitorPlay, bg: "bg-orange-50", color: "text-orange-600" },
  { href: "/quizzes?open=reader", label: "Reader", icon: BookOpen, bg: "bg-teal-50", color: "text-teal-600" },
  { href: "/study/kana", label: "Kana Practice", icon: Languages, bg: "bg-emerald-50", color: "text-emerald-600" },
];

// Friends opens the Study Circle sheet in place (like Add Cards) rather than
// navigating anywhere — there's no dedicated /friends page of your own to go to.
const QUICK_ACTION_PAGES: QuickAction[] = [
  { href: "/sensei", label: "Sensei", kanji: "先生", bg: "bg-rose-50", color: "text-rose-600" },
  { href: "/minigames", label: "Mini Games", icon: Gamepad2, bg: "bg-amber-50", color: "text-amber-600" },
  { action: "friends", label: "Friends", icon: Users, bg: "bg-cyan-50", color: "text-cyan-600", badgeKey: "friends" },
];

const SHOW_ON = new Set(["/", "/study", "/quizzes", "/sensei", "/stats"]);

function BottomNavInner() {
  const path = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const autoMiniViewport = useIsMiniViewport();
  const { isBusy } = useUploadGuard();
  const { showConfirm } = useAppAlert();
  const { user, loading, profileName, getReadAccessToken } = useAuth();
  const { friends, fetchFriends } = useFriendsContext();
  const [showQuickActions, setShowQuickActions] = useState(false);
  const [showAddCards, setShowAddCards] = useState(false);
  const [showFriends, setShowFriends] = useState(false);
  const [defaultDeckId, setDefaultDeckId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [blocklist, setBlocklist] = useState<string[]>([]);
  const [avatar, setAvatar] = useState<string | null>(null);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [streak, setStreak] = useState(0);
  const [weakBadge,setWeakBadge]=useState<{userId:string;day:string;count:number}|null>(null);
  const weakAccountRef=useRef(user?.id);weakAccountRef.current=user?.id;
  const weakReadVersion=useRef(0);
  const refreshWeakBadge=useCallback(async(id:string,day:string,current:()=>boolean)=>{
    const version=++weakReadVersion.current;
    try{
      const progress=await readWeakRescueProgress(id,day,()=>getReadAccessToken(id));
      if(version!==weakReadVersion.current||!current()||weakAccountRef.current!==id||day!==sgActivityDay())return;
      const count=progress.remaining.length;
      setWeakBadge(previous=>previous?.userId===id&&previous.day===day&&previous.count===count?previous:{userId:id,day,count});
    }catch{/* do not replace a verified snapshot with a failed read */}
  },[getReadAccessToken]);
  const weakWordsCount=weakBadge&&weakBadge.userId===user?.id&&weakBadge.day===sgActivityDay()?weakBadge.count:null;
  const [pendingWordsCount, setPendingWordsCount] = useState<number | null>(null);
  // Preload the three primary routes while the user is on any one of them.
  // Next.js normally prefetches links only when they are visible; proactively
  // warming these routes reduces the delay when switching between tabs.
  useEffect(() => {
    if (!user?.id || loading) return;
    const routes = ["/", "/study", "/stats"].filter(href => href !== path);
    routes.forEach(href => router.prefetch(href));
  }, [user?.id, loading, path, router]);


  // Warm the essential default deck lookup as soon as authentication is ready.
  // Add Cards should not wait for the optional Quick Actions badge/profile requests.
  useEffect(() => {
    if (!user?.id || loading || defaultDeckId) return;
    let cancelled = false;
    supabase.from("decks").select("id").eq("user_id", user.id).eq("is_default", true).maybeSingle()
      .then(({ data, error }) => {
        if (!cancelled && !error && data?.id) setDefaultDeckId(data.id);
      });
    return () => { cancelled = true; };
  }, [user?.id, loading, defaultDeckId]);

  // The middle Quick Action badge must be available before the sheet opens.
  // Query only the small pending queue and the existing weak-word count, not
  // the full deck. Refresh on navigation/resume and after struggle updates.
  useEffect(() => {
    if (!user?.id || loading) return;
    let cancelled = false;
    // Preserve the existing pending queue read/setter path, including its
    // original route/focus/struggle-event triggers. Only the weak counter shares
    // the secondary read cache and delayed burst refresh.
    const fetchPending=async()=>{
      const pending=await supabase.from("profiles").select("pending_words").eq("id",user.id).maybeSingle();
      if(cancelled)return;
      if(!pending.error&&pending.data)setPendingWordsCount((pending.data.pending_words||[]).length);
    };
    const fetchWeak=()=>{
      if(cancelled||!SHOW_ON.has(path)||document.visibilityState!=="visible"||!navigator.onLine)return;
      const day=sgActivityDay(),id=user.id;
      void refreshWeakBadge(id,day,()=>!cancelled);
    };
    const weakBurst=createMutationCoalescer(fetchWeak);
    const retryRescue=()=>{if(!cancelled&&weakAccountRef.current===user.id&&document.visibilityState==="visible")void flushWeakRescueRounds(user.id,()=>getReadAccessToken(user.id),()=>!cancelled&&weakAccountRef.current===user.id).catch(()=>0)};
    const fetchCounts=()=>{void fetchPending();fetchWeak();retryRescue();};
    const onWeak=(event:Event)=>{
      void fetchPending();
      const detail=(event as CustomEvent<{userId:string;day:string}>).detail;
      if(!detail||detail.userId===user.id&&detail.day===sgActivityDay())weakBurst.schedule();
    };
    const onRescueStorage=(event:StorageEvent)=>{if(event.key?.startsWith("flashkado_rescue_round_v1:"+encodeURIComponent(user.id)+":")){invalidateRescueRoundHistory(user.id);fetchWeak()}};
    const onRescue=(event:Event)=>{const detail=(event as CustomEvent<{userId:string;day:string}>).detail;if(detail?.userId===user.id&&detail.day===sgActivityDay())fetchWeak()};
    let observedDay=sgActivityDay();
    const retryInterval=window.setInterval(()=>{retryRescue();const day=sgActivityDay();if(day!==observedDay){observedDay=day;fetchWeak()}},60_000);
    void fetchCounts();
    const onFocus = () => { void fetchCounts(); };
    const onVisible = () => { if (document.visibilityState === "visible") void fetchCounts(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online",retryRescue);
    window.addEventListener(WEAK_RESCUE_UPDATED,onRescue);
    window.addEventListener("storage",onRescueStorage);
    window.addEventListener(WEAK_WORDS_UPDATED,onWeak);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online",retryRescue);
      window.removeEventListener(WEAK_RESCUE_UPDATED,onRescue);
      window.removeEventListener("storage",onRescueStorage);
      window.clearInterval(retryInterval);
      window.removeEventListener(WEAK_WORDS_UPDATED,onWeak);
      weakBurst.cancel();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user?.id, loading, path, getReadAccessToken, refreshWeakBadge]);

  // Load remaining details only when Quick Actions opens. Both badge paths
  // read the same rescue remaining snapshot, not the raw struggle count.
  useEffect(() => {
    if (!showQuickActions || !user?.id || loading) return;
    const id=user.id,todaySg=sgActivityDay();let cancelled=false;
    const current=()=>!cancelled&&weakAccountRef.current===id;
    // Fetch independently of the slower profile details so a delayed
    // profile cannot overwrite a newer rescue result.
    void refreshWeakBadge(id,todaySg,current);
    void (async () => {
      const {data:profile}=await supabase
        .from("profiles")
        .select("is_admin, blocked_words, avatar_url, referral_code, streak_count, pending_words")
        .eq("id", id)
        .single();
      if(!current())return;
      if (profile) {
        setIsAdmin(!!profile.is_admin);
        setBlocklist(profile.blocked_words || []);
        setAvatar(profile.avatar_url);
        setReferralCode(profile.referral_code);
        setStreak(profile.streak_count || 0);
        setPendingWordsCount((profile.pending_words || []).length);
      }
    })().catch(()=>{});
    return()=>{cancelled=true};
  }, [showQuickActions,user?.id,loading,refreshWeakBadge]);

  if (!SHOW_ON.has(path)) return null;
  // Hidden in the mini popup player, and on Study specifically once a desktop
  // browser window has been resized down small enough to trigger its Mini Mode
  // layout — other pages have no compact layout to fall back on, so they keep
  // their normal nav even on a narrow desktop window.
  if (searchParams.get("mini") === "1") return null;
  if (path === "/study" && autoMiniViewport) return null;
  if (loading || !user) return null;

  const guardedNavigate = (e: React.MouseEvent, href: string) => {
    if (href === path) return;
    if (isBusy) {
      // Native confirm() blocks synchronously so preventDefault can act on its
      // result right away; our custom confirm is async, so we always cancel the
      // Link's default navigation first and re-navigate manually if confirmed.
      e.preventDefault();
      showConfirm(
        "A batch upload is still running — leave anyway? It won't be cancelled, but you won't see the result.",
        { title: "Leave this page?", confirmLabel: "Leave", cancelLabel: "Stay" }
      ).then((ok) => { if (ok) router.push(href); });
    }
  };

  const renderTab = (tab: Tab) => {
    const active = path === tab.href;
    const color = active ? "text-indigo-600" : "text-slate-400";
    return (
      <Link
        key={tab.href}
        href={tab.href}
        onClick={(e) => guardedNavigate(e, tab.href)}
        className={`flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors active:opacity-70 ${color}`}
      >
        {tab.kanji ? (
          <span className={`text-base font-black leading-none ${color}`}>{tab.kanji}</span>
        ) : tab.icon ? (
          <tab.icon size={18} />
        ) : null}
        <span className="text-[8px] font-black uppercase tracking-widest">{tab.label}</span>
      </Link>
    );
  };

  // Already loaded globally (FriendsProvider at the root layout) — no extra fetch,
  // unlike the other two badges. Incoming requests only (someone adding you) — a
  // request you sent doesn't need any action from you, so it shouldn't nag here.
  // Same !isSentByMe check SocialDock's own "new request" dot already uses.
  const pendingFriendsCount = friends.filter((f) => f.status === "pending" && !f.isSentByMe).length;
  // One badge on the central launcher: pending additions take precedence.
  // Both underlying tile badges still display their respective counts.
  const quickBadgeCount = (pendingWordsCount ?? 0) > 0 ? pendingWordsCount! : (weakWordsCount ?? 0);
  const quickBadgeLabel = (pendingWordsCount ?? 0) > 0 ? "cards waiting to be added" : "struggling cards";

  const renderQuickActionTile = (item: QuickAction) => {
    const badgeCount =
      item.badgeKey === "weakWords" ? weakWordsCount :
      item.badgeKey === "addCards" ? pendingWordsCount :
      item.badgeKey === "friends" ? pendingFriendsCount :
      null;
    const inner = (
      <>
        <span className={`relative w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${item.bg}`}>
          {item.kanji ? (
            <span className={`text-base font-black ${item.color}`}>{item.kanji}</span>
          ) : item.icon ? (
            <item.icon size={20} className={item.color} />
          ) : null}
          {!!badgeCount && (
            <span className="absolute -top-1 -right-1 bg-indigo-600 text-white text-[9px] font-black rounded-full w-4 h-4 flex items-center justify-center">
              {badgeCount > 9 ? "9+" : badgeCount}
            </span>
          )}
        </span>
        <span className="text-[11px] font-bold text-slate-700 text-center leading-tight">{item.label}</span>
      </>
    );
    const className = "flex flex-col items-center gap-2 p-4 rounded-2xl border border-slate-100 bg-slate-50 active:scale-95 transition-all";
    if (item.action === "addCards" || item.action === "friends") {
      return (
        <button
          key={item.label}
          onClick={() => {
            setShowQuickActions(false);
            if (item.action === "addCards") setShowAddCards(true);
            else setShowFriends(true);
          }}
          className={className}
        >
          {inner}
        </button>
      );
    }
    return (
      <Link key={item.href} href={item.href!} onClick={() => setShowQuickActions(false)} className={className}>
        {inner}
      </Link>
    );
  };

  return (
    <>
      <nav
        className="fixed bottom-0 left-0 right-0 z-[200] bg-white/95 backdrop-blur-sm border-t border-slate-100 md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="flex items-stretch h-14">
          {TABS_BEFORE.map(renderTab)}
          <button
            onClick={() => setShowQuickActions(true)}
            aria-label={quickBadgeCount > 0 ? `Quick Actions: ${quickBadgeCount} ${quickBadgeLabel}` : "Quick Actions"}
            className="flex-1 flex flex-col items-center justify-center"
          >
            <span className="relative -mt-6 active:scale-95 transition-all">
              <Logo className="w-9 h-11" />
              {quickBadgeCount > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-5 h-5 px-1 rounded-full border-2 border-white bg-rose-500 text-white text-[10px] leading-none font-black flex items-center justify-center tabular-nums">
                  {quickBadgeCount > 99 ? "99+" : quickBadgeCount}
                </span>
              )}
            </span>
          </button>
          {TABS_AFTER.map(renderTab)}
        </div>
      </nav>

      {/* Quick Actions sheet — the 5 quiz/content modes + Kana Practice up top,
          Sensei and Mini Games (no longer their own tabs) under Pages below. */}
      {showQuickActions && (
        <>
          <div
            className="fixed inset-0 z-[240] bg-black/40 backdrop-blur-sm md:hidden"
            onClick={() => setShowQuickActions(false)}
          />
          <div
            className="fixed bottom-0 left-0 right-0 z-[241] bg-white rounded-t-3xl shadow-2xl p-6 max-h-[80vh] overflow-y-auto md:hidden"
            style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
          >
            <div className="flex items-center justify-between mb-5">
              <p className="text-lg font-black text-slate-800">Quick Actions</p>
              <button onClick={() => setShowQuickActions(false)} className="text-slate-400 hover:text-slate-600 active:scale-90 transition-all">
                <X size={20} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 mb-6">
              {QUICK_ACTIONS.map(renderQuickActionTile)}
            </div>

            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Pages</p>
            <div className="grid grid-cols-3 gap-3">
              {QUICK_ACTION_PAGES.map(renderQuickActionTile)}
            </div>
          </div>
        </>
      )}

      {user?.id && defaultDeckId && (
        <AddWordsSheet
          userId={user.id}
          deckId={defaultDeckId}
          isAdmin={isAdmin}
          blocklist={blocklist}
          open={showAddCards}
          onClose={() => setShowAddCards(false)}
          onQueueCountChange={setPendingWordsCount}
        />
      )}

      <AnimatePresence>
        {showFriends && user?.id && (
          <SocialDock
            userId={user.id}
            username={profileName ?? ""}
            myStreak={streak}
            myAvatar={avatar}
            referralCode={referralCode}
            friends={friends}
            onClose={() => setShowFriends(false)}
            fetchFriends={fetchFriends}
          />
        )}
      </AnimatePresence>
    </>
  );
}

export default function BottomNav() {
  return (
    <Suspense fallback={null}>
      <BottomNavInner />
    </Suspense>
  );
}
