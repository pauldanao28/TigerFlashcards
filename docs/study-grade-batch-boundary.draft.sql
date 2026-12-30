-- REVIEW / SYNTHETIC ONLY. Not a migration, no activation procedure.
-- Compose only after the exact prior preparatory draft in an empty fixture.
-- Existing role/trigger/ACL/cascades, privileged writers, real concurrency,
-- compatibility clients and owner approval are HARD gates; never apply live.
-- This draft intentionally rejects unclassified/privileged writes; cannot be
-- installed on a live project until their existing semantics are bridged.
begin;
alter table flash_study_batch_private.account_mode drop constraint account_mode_mode_check;
alter table flash_study_batch_private.account_mode add constraint study_batch_mode_check
 check(mode in ('legacy','frozen','batch','paused'));
alter table flash_study_batch_private.account_mode add column legacy_revision bigint not null default 0
 check(legacy_revision between 0 and 9007199254740991);
-- Private transaction-scoped allowlist, not a client-settable GUC or JWT flag.
create table flash_study_batch_private.write_permit(
 user_id uuid not null, tx_id bigint not null, primary key(user_id,tx_id)
);
alter table flash_study_batch_private.write_permit enable row level security;
revoke all on flash_study_batch_private.write_permit from public,anon,authenticated,service_role;
create function flash_study_batch_private.lock_account(u uuid) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if u is null then raise exception 'Unclassified Study writer requires explicit account bridge'; end if;
 -- The statement guard must see a fresh post-lock mode, not a pre-activation
 -- repeatable-read transaction snapshot. Real PostgREST transaction semantics
 -- and every privileged path must be proven before installation.
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Study write requires verified read committed boundary';end if;
 perform pg_advisory_xact_lock(hashtextextended('flashkado-study-cutover-v1:'||u::text,0));
end $$;
create function flash_study_batch_private.mode_for(u uuid) returns text
language sql volatile security definer set search_path=pg_catalog,pg_temp as $$
 select coalesce((select mode from flash_study_batch_private.account_mode where user_id=u),'legacy')
$$;
create function flash_study_batch_private.require_legacy_writer(u uuid) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform flash_study_batch_private.lock_account(u);
 if flash_study_batch_private.mode_for(u)<>'legacy' then raise exception 'Legacy Study writer held; retain exact queue for reconciliation';end if;
end $$;
-- Statement-level lock BEFORE ordinary row/tuple locks. Row-only lock is
-- insufficient and can deadlock a batch that locks account then score row.
create function flash_study_batch_private.guard_study_statement() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid(); m text;
begin
 if tg_op='TRUNCATE' then raise exception 'Unclassified Study truncate denied';end if;
 perform flash_study_batch_private.lock_account(u);
 m:=flash_study_batch_private.mode_for(u);
 if m='legacy' then
  -- Only prepared pilot accounts have a row. No per-event revision writes
  -- for other legacy accounts. Any admitted pilot mutation invalidates a
  -- prior drain proof. A failed statement rolls back its revision too.
  update flash_study_batch_private.account_mode set legacy_revision=legacy_revision+1
   where user_id=u and mode='legacy';
 elsif m='batch' and tg_table_schema='public' and tg_table_name in ('user_scores','study_review_events')
   and exists(select 1 from flash_study_batch_private.write_permit where user_id=u and tx_id=txid_current()) then
  null; -- The trusted atomic batch wrapper owns this exact transaction.
 else raise exception 'Study writer held; retain exact local payload';end if;
 return null;
end $$;
create function flash_study_batch_private.guard_study_owner_row() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 -- user_scores and study_review_events use non-null user_id. Do not use
 -- current_user (SECURITY DEFINER) as the authenticated principal.
 if tg_op in ('UPDATE','DELETE') then
  if old.user_id is distinct from auth.uid() then raise exception 'Cross-account Study write denied';end if;
 end if;
 if tg_op in ('UPDATE','INSERT') then
  if new.user_id is distinct from auth.uid() then raise exception 'Cross-account Study write denied';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
-- Membership/reset paths cannot race activation either; after freeze they are
-- deliberately unavailable until exact compatible init/membership/delete paths.
-- Cascades and privileged/system operations are not proven; do NOT install.
create trigger study_cutover_scores_statement before insert or update or delete or truncate on public.user_scores
 for each statement execute function flash_study_batch_private.guard_study_statement();
create trigger study_cutover_review_statement before insert or update or delete or truncate on public.study_review_events
 for each statement execute function flash_study_batch_private.guard_study_statement();
create trigger study_cutover_decks_statement before insert or update or delete or truncate on public.decks
 for each statement execute function flash_study_batch_private.guard_study_statement();
create trigger study_cutover_deck_cards_statement before insert or update or delete or truncate on public.deck_cards
 for each statement execute function flash_study_batch_private.guard_study_statement();
create trigger study_cutover_scores_owner before insert or update or delete on public.user_scores
 for each row execute function flash_study_batch_private.guard_study_owner_row();
create trigger study_cutover_review_owner before insert or update or delete on public.study_review_events
 for each row execute function flash_study_batch_private.guard_study_owner_row();

-- Exact Git legacy review body, unchanged except shared lock before card lock.
-- 20261119_study_review_events.sql blob 8f91b658cc2f68552c252f67e260f6501b8a2f53.
create or replace function public.record_study_review(
  p_card_id uuid, p_direction text, p_passed boolean
) returns void language plpgsql security definer
set search_path = public, pg_temp as $$
declare v_previous timestamptz;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_direction not in ('jp_to_en','en_to_jp') then raise exception 'Invalid direction'; end if;
  perform flash_study_batch_private.require_legacy_writer(auth.uid());
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || ':' || p_card_id::text, 0));
  select max(reviewed_at) into v_previous from public.study_review_events
    where user_id = auth.uid() and card_id = p_card_id;
  insert into public.study_review_events(user_id, card_id, direction, passed, previous_reviewed_at)
    values(auth.uid(), p_card_id, p_direction, p_passed, v_previous);
end; $$;

-- Exact Git queued review body, unchanged except shared lock before card lock.
-- 20261217093000_reliable_review_streak.sql blob 41253bc36cdae3015e2c7ce7885d792103472855.
CREATE OR REPLACE FUNCTION public.record_study_review_queued(
  p_card_id uuid, p_direction text, p_passed boolean,
  p_event_id uuid, p_reviewed_at timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := auth.uid();
  v_previous timestamptz;
  v_time timestamptz := p_reviewed_at;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in required'; END IF;
  IF p_event_id IS NULL THEN RAISE EXCEPTION 'Event id required'; END IF;
  IF p_direction NOT IN ('jp_to_en','en_to_jp') THEN RAISE EXCEPTION 'Invalid direction'; END IF;
  -- Do not drop genuine old offline grades after a long disconnected period.
  IF v_time IS NULL OR v_time > now() + interval '5 minutes'
  THEN RAISE EXCEPTION 'Invalid or future review timestamp'; END IF;

  -- Serialize attempts on the same word and deduplicate retries across devices.
  PERFORM flash_study_batch_private.require_legacy_writer(v_user);
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_card_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.study_review_events
    WHERE user_id = v_user AND client_event_id = p_event_id
  ) THEN RETURN; END IF;

  SELECT max(reviewed_at) INTO v_previous
  FROM public.study_review_events
  WHERE user_id = v_user AND card_id = p_card_id
    AND reviewed_at < v_time;

  INSERT INTO public.study_review_events
    (user_id, card_id, direction, passed, reviewed_at, previous_reviewed_at, client_event_id)
  VALUES
    (v_user, p_card_id, p_direction, p_passed, v_time, v_previous, p_event_id)
  ON CONFLICT DO NOTHING;
END;
$$;

-- Keep the already verified candidate scoring/receipt body byte-for-byte,
-- move only the NEW unshipped RPC into a private schema and guard its entry.
alter function public.apply_study_grade_batch(jsonb) set schema flash_study_batch_private;
revoke all on function flash_study_batch_private.apply_study_grade_batch(jsonb) from public,anon,authenticated,service_role;
create function public.apply_study_grade_batch(p_events jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid(); result jsonb; tx bigint;
begin
 perform flash_study_batch_private.lock_account(u);
 if flash_study_batch_private.mode_for(u)<>'batch' then raise exception 'Study batch not activated';end if;
 tx:=txid_current();
 insert into flash_study_batch_private.write_permit(user_id,tx_id) values(u,tx);
 result:=flash_study_batch_private.apply_study_grade_batch(p_events);
 delete from flash_study_batch_private.write_permit where user_id=u and tx_id=tx;
 return result;
end $$;
revoke all on function public.apply_study_grade_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.apply_study_grade_batch(jsonb) to authenticated;
revoke all on function flash_study_batch_private.lock_account(uuid) from public,anon,authenticated,service_role;
revoke all on function flash_study_batch_private.mode_for(uuid) from public,anon,authenticated,service_role;
revoke all on function flash_study_batch_private.require_legacy_writer(uuid) from public,anon,authenticated,service_role;
revoke all on function flash_study_batch_private.guard_study_statement() from public,anon,authenticated,service_role;
revoke all on function flash_study_batch_private.guard_study_owner_row() from public,anon,authenticated,service_role;

-- NO preparation/freeze/activate/pause API, no seed, no existing data changes.
-- Later exact owner-approved server state transition must use lock_account
-- FIRST, require verified device inventory + both queue proofs + matching
-- legacy_revision, freeze, reverify canonical baseline, establish opaque
-- epochs, then activate only exact frozen mode. Never downgrade to legacy.
-- All system/privileged role writes, FK cascades and table-owner bypasses must
-- be resolved as separate approved capabilities before production installation.
commit;
