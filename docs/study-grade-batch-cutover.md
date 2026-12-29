# Study grade batching — compatibility-gated standalone draft

**Not a release candidate. Do not import these modules into StudyView or any current app route. No database migration or RPC implementation has been created.**
Exact inspected production: `pauldanao28/TigerFlashcards` `revamp1` at `7dc4474f2b43127e724f1186505af0b97b866de0`. Routine #2/#3/#4 draft is separate and is not included.

## Verified queued review SQL recovered from Git

Exact `supabase/migrations/20261217093000_reliable_review_streak.sql`, blob `41253bc36cdae3015e2c7ce7885d792103472855`, recovered via main-to-revamp1 compare. The preceding `20261119_study_review_events.sql` defines owner-only SELECT and generated `gap_days`. The later migration adds nullable `client_event_id uuid`, partial unique (user_id,client_event_id), and authenticated-only `record_study_review_queued(uuid,text,boolean,uuid,timestamptz)` SECURITY DEFINER. It takes auth.uid, validates direction/event/timestamp (up to five minutes future, unbounded historical offline), locks `hashtextextended(user:card,0)`, checks prior event UUID, finds max earlier reviewed_at and inserts, ON CONFLICT DO NOTHING.

Two correctness gaps must not be hidden:
- Same account UUID with a different payload returns silently; new grade receipt must compare immutable canonical fields/fingerprint, reject mismatch and not apply a score delta. Existing review UUID without matching new receipt is ambiguous legacy data; quarantine/reconcile, never guess.
- Late offline review sets its previous earlier timestamp but **does not recompute an already-stored later neighbor**; retention gap_days may reflect insertion order. Preserve the exact existing semantics for the draft; correcting historical neighbor gaps requires separately reviewed/approved schema/function work and targeted tests, no silent repair or retroactive reward.
- Existing queued RPC authenticates user, **does not validate deck/card membership** in the function, so new authenticated batch must prove exact current owner/deck/card membership before invoking it. Existing table/RLS constraints can't be inferred from TypeScript. No live metadata/schema introspection was performed.

Existing `update_streak(uuid)` verifies auth.uid and ≥10 passed recorded Study events for current Singapore day, then invokes `reconcile_study_streak`. Original queued timestamps matter across midnight; Already Know is not an actual review. Preserve exact contract.

## Verified conflicting legacy writers (not exhaustive schema proof)

| Current source | Observed operation |
|---|---|
| src/lib/offlineScoreQueue.ts:64,94+ | absolute scores_json upsert, collapses one row/card, direct online write first then local retry |
| src/lib/offlineReviewQueue.ts:29+,70+ | independent UUID event queue, original timestamp, per-event RPC; separate identity from score queue |
| src/components/StudyView.tsx:1404+,1839+ | real Grade and Already Know absolute snapshot via score fence; priority updates independent |
| src/components/WeakWordsQuiz.tsx:360+ | absolute cumulative jp_to_en grade upsert |
| src/components/SentenceQuiz.tsx:353,420+ | zero initialization/upsert and absolute cumulative reading grades |
| src/components/KnownWordsTriage.tsx:51 | direct known-word seed upsert |
| src/components/OnboardingModal.tsx:227 | direct initial score insert |
| src/components/SourceStudy.tsx:39 | initial score upsert ignoreDuplicates + deck link |
| src/app/stats/page.tsx:739+,1342+ | score deletion, add-card insert, priority updates; account-delete RPC at707 |
| src/app/api/admin/fix-known-pass/route.ts:45 | direct administrative score repair |
| src/components/Dashboard.tsx | existing Home manual score/review flush and reconcile |

Source types `src/lib/types.ts` and migrations `20261005000000_add_priority_words.sql`, `20261016110000_reflex_time_tracking.sql` prove fields and existing deltas, NOT full server constraints/ownership/defaults. Exact initial user_scores/decks/deck_cards schema, reset paths and grants were not retrieved from the available Git source (known schema/type paths absent; compare endpoint capped 300 files). Do not assume production migration state.

## Standalone client draft

- A single per-account IndexedDB read/write transaction allocates installation UUID, event UUID, stable monotonic local sequence and exact pre-grade baseline before the card advances. Queue bound 5000; no silent discard. Preserve unchanged timestamps across retries, real Grade vs Already Know, direction/pass/fail, optional nonnegative safe-integer Reflex milliseconds on Pass only; no content/privacy expansion.
- Opaque `membershipEpoch` and `scoreEpoch` are **required future contract tokens**, not existing columns. They deliberately make stale delete/reinsert/reset events fail closed. The exact schema and authorized mechanism for producing them must be reviewed. No fabricated generation from client clocks.
- Transaction freezes canonical pre-grade baseline while pending; delayed absolute reads that might already include a lost-response event cannot double-overlay. Acknowledged canonical score revision and exact per-UUID receipt settle transactionally; pending added midflight retained; mismatch/incomplete ACK keeps all exact UUIDs. Rejected permanent event retained in separate conflict list, no hidden drop. Never replay synthetic Known Seed as review/streak; seed only both totals zero.
- Durable per-account flush lease serializes same-installation tabs (module single flight alone insufficient); 30s lease, bounded request ≤15s, late revoked lease response cannot settle. Batch max50, trigger20 or 15s trailing/45s age; explicit reconnect/manual/exit/10th-pass flush. No network when offline/clean. Timeout/lost response retains exact UUIDs. Account switch hides state/cancels dispatch, no stale response application. Future app must show durable-write failure before card advances and pending/conflicts status.
- Reference server is pure synthetic state transaction, not working SQL/RPC: deduplicate exact UUID+payload, validate account and injected membership/score epochs, score deltas and original history, Known Seed no review, preserve unrelated fields, max timestamp, old review UUID quarantine, deterministic exact ACK. Conservative no historical neighbor recompute. Tests prove the design model only, not actual Supabase schema/transactions.

## Required cutover before any active integration or deploy (hard blocker)

1. Obtain owner-approved exact authoritative schema/policy/grant baseline and queued SQL provenance without live exploratory scans. Verify the new narrow additive receipt table and atomic batch transaction against isolated schema: unique (user_id,event_id), immutable canonical payload, account and deck/card membership, explicit score/reset epoch, least privilege/owner RLS, authenticated only, fixed search_path, no public/anon EXECUTE. Use invoker where permissions suffice; existing queued recorder is definer and must not be relied upon for membership. Server owns score base/additive lock and new revision, not client absolute totals. Sorted user/card locks consistent with existing recorder, atomic receipt+history+score. Future SQL can collapse multiple accepted grades to one score-row update only AFTER all unique review events are recorded. Never modify existing functions/policies/grants without explicit owner approval.
2. Prove all current score writers above and any unseen paths are compatible. Stale installed PWAs can still issue direct absolute upserts after new batch commits, overwriting both directions/reflex; a new-client version flag alone doesn't prevent this. Require owner-approved coordinated old-client sunset/minimum-version and server enforcement at the actual write boundary, including other quiz/seed/reset/admin pathways. Any necessary existing grant/RPC/policy changes are separately approved and validated; no unilateral modification. Priority-only updates may remain if column-level contract proved.
3. Existing score and review queues cannot be losslessly paired: no shared grade UUID, collapsing absolute score snapshots, possible response loss after old upsert or review committed. Do not translate, reassign UUIDs, delete, silently replay against a new baseline, or clear caches. Preserve exact old account queues and reconcile under controlled legacy compatibility, or quarantine with explicit user review. Only clean/reconciled account can opt new path; old writers must already be prevented. Keep original legacy backup and no automatic conversion.
4. Validate deleted/reinserted/reset membership generation, canonical revision read fences, stale account and auth recovery, 10th-pass exact existing review verification before streak, Home manual sync/reconnect, actual fake+real IndexedDB transactions and signed-in mobile/PWA smoke, plus all existing score/streak/review/mastery semantics. No unrelated AI/provider changes or replay of current separate gamification side effects. Measure real write count only after exact integration. Rollback disables new dispatch first; preserve all new pending UUIDs, never downgrade them into absolute legacy snapshots.
5. Production cutover and migration require explicit owner-approved exact candidate after independent QA and review. Until then standalone modules/tests only, no live data, database introspection, production or provider operation.

## Reproduce local draft checks

Node 24: `node --test tests/studyGradeBatch.test.mjs` (pure reference transaction and ledger). Optional isolated dev-only fake-indexeddb 6.2.5 runtime: `node --test tests/studyGradeBatch.idb.mock.test.mjs`; use an isolated test dependency environment, do not add it to the production bundle or lockfile. This is a synthetic IndexedDB implementation, not actual Chromium/PWA acceptance.
