# Count-only routine draft checkpoint

Owner-approved count-only scope replaces the superseded time-tracking candidate. The branch starts from verified live 7dc4474; previous time-based draft remains untouched. Existing #3 ten-pass daily streak and #4 Weak Words rescue are extracted from reviewed code without active-time hooks or time migrations. The existing reviewed rescue migration is preserved; no database apply.

This checkpoint adds inactive count model, unique receipt keys, owner/day separated local outbox, daily target defaults, and additive SQL concept. No app imports, no count UI or new network operation yet. Count model tests are committed but execution pending because local executor is not available; SQL draft still requires isolated tests and official migration creation. Not release-ready.

## Next slices
- Audit exact Study/Reflex immutable review event semantics, retain ten-pass streak separately. Read existing events without extra writes. For Weak Words use finalized round completed IDs, not extra per-grade receipts. Reconcile pending event IDs to avoid counted twice on ACK. Existing results or source-specific IDs required, exclude historical backfill.
- Add bounded, retry-safe authenticated transport (original account JWT, lifetime generation/abort, one dirty flight, exact canonical ACK, no empty/offline writes, cap/timeout/backoff, no per-tap RPC). Batched upsert ignore duplicate key; read exact canonical receipt day.
- Handle cross-device replay canonical day conflict explicitly; don't falsely acknowledge changed payload; don't optimistically count a known already-completed unit. Retain confirmed identities until safe server dedupe.
- Owner-scoped targets revision CAS with user-directed goal saves only; progress bars show counts not time. Default 10/5/5/5/3; 0 disables target. Keep existing theme.
- Wire each approved source with explicit stable completion ID. Reader and Grammar Learn need explicit finish; Watch uses actual video plus deliberately finished meaningful section (same section replay never counts); Read Aloud repeat and Shadowing share passage+repeat identity, comprehension once per passage; conversation turn direction one primary; real-life explicit finish after reveal; quiz question/round actual grade; Kana and applicable games only real scored answers. No utility, Color Focus, Sensei generic chat, open/flip/playback/reveal alone. No microphone, provider, #5.
- Independent source coverage, persistence, owner/SG midnight, source identity, replay, concurrency/ACK, bounded I/O, SQL RLS and full mobile build before exact release. Existing migrations and live provider remain untouched.

## Integration checkpoint
Count transport, IDB atomic receipt journal, original JWT fence, bounded transaction append and snapshot reconciliation, five count bars and explicit revision-based target Save are now wired in the draft. Existing Study review queue dispatches dirty-source notification only (no additional grade write). Existing Weak rescue events are consumed. Confirmed counts and pending local activity are presented separately rather than risking a double count. New explicit activity source adapters remain to implement. This active-import draft is NOT release-ready without official count migration, full mapping, SQL and runtime tests, independent QA/review and guarded preview. No DB applied.

Reader now has explicit Finish reading using its existing saved passage ID. Watcher has explicit Finish section with stable video ID and fixed 3-minute position section (not elapsed practice time), no autoplay or caption-tick credit. Existing playback/lookup preserved. Same section is one identity across days and transcript edits. Remaining explicit sources: Grammar quiz/Learn, Kana, applicable games, sentence/listening quiz, conversation direction, Read Aloud understanding/full repeat + Shadowing shared identity, Real Life explicit completion. Count SQL syntax corrected before any live action. Independent IDB fixture passed; exact new model and Watch identity fixture passed. Full source coverage and all integration verification still pending.


## Source coverage checkpoint (Count-only)
| Source | Completion trigger and immutable identity | Exclusions |
| --- | --- | --- |
| Study / Reflex | Existing immutable submitted review event; pass or fail, existing ten-pass streak stays separate | Know seed, flip, no new receipt writes |
| Weak Words | Existing finalized rescue round and unique completed card IDs | Abandon/wrong-only, no extra grade writes |
| Grammar Quiz | Actual choice or finalized writing grade, generated round UUID + question index | Open, reveal without writing grade |
| Sentence Quiz | Self-grade, reading or attempted EN→JP production; same round UUID + question slot | Blank production, reveal, retry, no double skill credit |
| Listening Quiz | Actual self-grade after reveal, round UUID + index | Open, TTS, replay, reveal |
| Conversation | Successful existing answer check, round UUID + turn index, fixed direction | Empty input, failed feedback, retry |
| Reader / Watcher | Explicit Finish saved passage or video section | Passive opening, playback, replay |
| Read Aloud comprehension | Accepted existing understood action, passage SHA-256 ID | Meaning review/open |
| Read Aloud / Shadowing | Accepted existing full repeat, shared passage + practice epoch + ordinal; Shadowing uses parent action only after all sentences | Audio playback, single sentence Next, notes, reset itself |
| Real Life | Explicit Finish speaking attempt after reveal, append-only cache card ID + level + slot | Open, hint, reveal, skip |
| Kana | Actual Got it/Missed grade after flip, quiz round + character slot | Chart, audio, flip, Skip |
| Grammar Learn | Explicit Finish lesson on pattern ID | Opening list, example audio |
| Listen & Pick / Speed Match / Survival | Actual clicked choice/answer (pass or fail), round UUID + spawned unit slot | Playback/replay, idle timer, falling/missed without answering |
| Kanji Rain | Deliberate opposite-side pair attempt keyed by unique JP tile ID; once per spawned JP tile | Single tap, same-side selection, fall, duplicate retry |
| Translate / Add Cards / generic Sensei / Color Focus | None | Utility and non-language activity are excluded |

Explicit new receipts use only the durable account-scoped outbox; existing event/score logic is untouched. Receipt identity excludes date; Singapore day captured at actual action, with Read Aloud captured before awaited local acceptance. No new per-grade network operation and no time tracker or #5. Read Aloud comprehension/repeat count receipt is stored separately after accepted existing practice intent; crash/dual-store failure and concurrent real cross-device same-ordinal behavior require explicit integration QA. All source hooks present, but not a release candidate until integrated auth/batching/runtime and mounted source QA, official corrected count migration, independent exact review, and protected dummy staging build. No live DB or deployment.

## Durability checkpoint
Accepted Read Aloud comprehension and full repeat actions now append a routine completion receipt within the same existing per-account local Read Aloud outbox transaction; no separate post-acceptance write gap. New repeat intents carry the exact next ordinal; an already-satisfied ordinal on cloud replay is acknowledged without incrementing practice twice, while missing ordinals and changed epochs cannot be credited locally. Legacy queued intents retain prior semantics. The routine provider drains up to 50 bridge rows at a time into its unique Count IDB before removing the exact bridge copy, so a crash/retry or account switch does not discard a locally accepted action. No historical backfill and no new per-action network call. The original observed Singapore day stays with each local receipt until the server supplies the canonical day. Tests cover serialized mocked coordinator, concurrent replay, two-store crash/retry, account generation, original JWT and malformed responses. Actual browser/IndexedDB integration, full TypeScript/build and official migration remain required before release.

The actual IndexedDB transaction API fixture (fake-indexeddb 6.2.5, Node 24) passed concurrent same-account local mutations, both transfer copies, crash after destination commit, concurrent drain and account fence. Official Supabase CLI 3.8.0 generated `20261229153608_routine_count_only_sync.sql`; SQL matches the previously independently tested `220291b14` draft except header comment. The earlier Weak Rescue migration remains exact and precedes this migration. No apply or release performed.
