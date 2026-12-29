import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("pending queue behavior stays original: stable React setter, direct profile count reads and original refresh triggers, no write overlay",()=>{
 const nav=read("src/components/BottomNav.tsx"),reads=read("src/lib/activityReads.ts");
 assert.ok(nav.includes('const [pendingWordsCount, setPendingWordsCount] = useState<number | null>(null);'));
 assert.ok(nav.includes('supabase.from("profiles").select("pending_words").eq("id",user.id).maybeSingle()'));
 assert.ok(nav.includes('is_admin, blocked_words, avatar_url, referral_code, streak_count, pending_words'));
 assert.ok(nav.includes('onQueueCountChange={setPendingWordsCount}'));
 assert.ok(nav.includes('const onWeak=(event:Event)=>{\n      void fetchPending();'));
 assert.ok(nav.includes('window.addEventListener("focus", onFocus)'));
 assert.doesNotMatch(nav,/pendingWordsOverlay|pendingLocalVersion|capturePendingWordsRead|readPendingCount/);
 assert.doesNotMatch(reads,/pending_words|pendingWordsBadge|PendingWordsWrite|readPendingCount/);
});
test("actual grade/streak/award/explained write entry points remain; only secondary reads coalesce",()=>{
 const study=read("src/components/StudyView.tsx"),dash=read("src/components/Dashboard.tsx"),stats=read("src/app/stats/page.tsx"),weak=read("src/components/WeakWordsQuiz.tsx"),explained=read("src/hooks/useLineExplain.ts");
 for(const token of ['rpc("record_daily_struggle"','rpc("bump_reflex_struggle"','rpc("update_streak"','enqueueReview(user.id, currentCard.id, mode, isPass)','upsertScoreOrQueue(payload.user_id,payload,canSend)','flushReviewQueue(user.id)'])assert.ok(study.includes(token),token);
 assert.ok(study.includes('readWeakIds(id,day)'));assert.ok(study.includes('reconcileStreakCached(user.id,false,p.streak_count??0)'));
 assert.ok(study.includes('checkBadgesCached(user.id,true)'));assert.ok(dash.includes('rpc("get_dashboard_data"'));assert.ok(dash.includes('reconcileStreakCached(user.id,true)'));
 assert.ok(stats.includes('readDailyStruggleDetails(id,day)'));assert.ok(stats.includes('readDailyExplainedLines(id,day)'));assert.ok(weak.includes('rpc("record_daily_struggle"'));assert.ok(explained.includes('rpc("record_explained_line"'));
});
