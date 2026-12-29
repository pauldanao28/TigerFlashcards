# Read Aloud account sync – integration verification notes

Implementation: existing Read Aloud UI now uses account-scoped IndexedDB, legacy snapshot backup, validated compact state, pending device sequence, explicit conflicts, and the shared authenticated Supabase client. No existing table/function or scoring/generation behavior changed.

The exact generated migration `supabase/migrations/20261229103721_read_aloud_account_sync.sql` matches the reviewed SQL draft byte-for-byte. The SQL copy under docs exists solely for isolated RLS fixture; only the supabase/migrations path is migration-discovered. Do not run the production migration or deploy until independent Yui/Riku checks and the exact release gate.

## Verification

- `tests/readAloudSync.test.mjs`: synthetic state/CAS/device replay, legacy, offline, cap, stale remove/restart, explicit conflict resolution, no per-tap writes and fresh reopen.
- `docs/read-aloud-sync-rls.test.mjs`: root isolated RLS/CAS checks; no live DB.
- `docs/read-aloud-sync-idb.test.mjs`: actual local Chromium multi-context IndexedDB transaction, account separation, offline close/reopen and batched mocked CAS. Loopback only; no real user/account.
- UI scope: explicit Generate only, manual repeat, target, understanding, save/re-add, switch/new/stop, remove/restart, conflict review and retry. Auth sign-out/mismatch immediately invalidates UI; account keys and pending outbox retained for same-user reopen.
- Unresolved or failed cloud work retains device outbox and legacy keys. Sync status is not "Synced" until acknowledged. Explicit close best effort flush; durable outbox survives offline.
- Remaining: independent scoped UI QA and actual browser fixture, exact staging build with approved migration sequencing. Production user data has not been touched.

Shadowing is deliberately excluded.
