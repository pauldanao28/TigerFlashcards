-- REVIEW / SYNTHETIC ONLY. Compose after exact preparatory + boundary drafts.
-- Account self-delete bridge for the observed no-argument RPC only.
-- Not a migration, no activation API. Global privileged writers, GoTrue
-- direct deletion, shared-card deletion, old clients and concurrency remain gates.
begin;
create table flash_study_batch_private.delete_permit(
 tx_id bigint primary key,user_id uuid not null
);
create table flash_study_batch_private.delete_manifest(
 tx_id bigint not null references flash_study_batch_private.delete_permit(tx_id) on delete cascade,
 relation text not null check(relation in ('decks','deck_cards','user_scores','study_review_events')),
 row_key jsonb not null,primary key(tx_id,relation,row_key)
);
alter table flash_study_batch_private.delete_permit enable row level security;
alter table flash_study_batch_private.delete_manifest enable row level security;
revoke all on flash_study_batch_private.delete_permit,flash_study_batch_private.delete_manifest from public,anon,authenticated,service_role;

-- The trusted deletion wrapper locks before parent or dependent row locks.
-- Ordinary writes verify the actor still exists after acquiring that lock;
-- a deleted user with a stale JWT cannot recreate protected progress.
create or replace function flash_study_batch_private.lock_account(u uuid) returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if u is null then raise exception 'Unclassified Study writer requires explicit account bridge';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Study write requires verified read committed boundary';end if;
 perform pg_advisory_xact_lock(hashtextextended('flashkado-study-cutover-v1:'||u::text,0));
 if not exists(select 1 from auth.users where id=u) then raise exception 'Study account is no longer active';end if;
end $$;

create or replace function flash_study_batch_private.guard_study_statement() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid(); m text; deletion_owner uuid;
begin
 if tg_op='TRUNCATE' then raise exception 'Unclassified Study truncate denied';end if;
 select user_id into deletion_owner from flash_study_batch_private.delete_permit where tx_id=txid_current();
 if found then
   if tg_op<>'DELETE' or u is distinct from deletion_owner or tg_table_schema<>'public'
      or tg_table_name not in ('decks','deck_cards','user_scores','study_review_events')
   then raise exception 'Account deletion permit does not allow this statement';end if;
   -- The parent may already be deleted and its mode row cascaded. Permit
   -- must be checked before ordinary existence/mode tests; the row guard
   -- consumes each exact key. No blanket trigger-depth/privileged bypass.
   return null;
 end if;
 perform flash_study_batch_private.lock_account(u);
 m:=flash_study_batch_private.mode_for(u);
 if m='legacy' then
  update flash_study_batch_private.account_mode set legacy_revision=legacy_revision+1
   where user_id=u and mode='legacy';
 elsif m='batch' and tg_table_schema='public' and tg_table_name in ('user_scores','study_review_events')
   and exists(select 1 from flash_study_batch_private.write_permit where user_id=u and tx_id=txid_current()) then null;
 else raise exception 'Study writer held; retain exact local payload';end if;
 return null;
end $$;

create or replace function flash_study_batch_private.guard_study_owner_row() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare deletion_owner uuid; k jsonb;
begin
 select user_id into deletion_owner from flash_study_batch_private.delete_permit where tx_id=txid_current();
 if found then
  if tg_op<>'DELETE' or auth.uid() is distinct from deletion_owner or tg_table_schema<>'public' then
    raise exception 'Account deletion permit does not allow this row';
  end if;
  case tg_table_name
   when 'user_scores' then
    if old.user_id is distinct from deletion_owner then raise exception 'Cross-account Study delete denied';end if;
    k:=jsonb_build_array(old.user_id::text,old.card_id::text);
   when 'study_review_events' then
    if old.user_id is distinct from deletion_owner then raise exception 'Cross-account Study delete denied';end if;
    k:=jsonb_build_array(old.id::text);
   when 'decks' then
    if old.user_id is distinct from deletion_owner then raise exception 'Cross-account Study delete denied';end if;
    k:=jsonb_build_array(old.id::text);
   when 'deck_cards' then
    -- Its own parent may be gone. Use only the exact pre-captured owned key.
    k:=jsonb_build_array(old.deck_id::text,old.card_id::text);
   else raise exception 'Unclassified Study deletion row';
  end case;
  delete from flash_study_batch_private.delete_manifest
   where tx_id=txid_current() and relation=tg_table_name and row_key=k;
  if not found then raise exception 'Account deletion row outside exact manifest';end if;
  return old;
 end if;
 -- Preserve previously reviewed ordinary score/review actor rules and
 -- existing membership statement/RLS rules; no new cross-account grant.
 if tg_table_name in ('user_scores','study_review_events') then
  if tg_op in ('UPDATE','DELETE') then
   if old.user_id is distinct from auth.uid() then raise exception 'Cross-account Study write denied';end if;
  end if;
  if tg_op in ('UPDATE','INSERT') then
   if new.user_id is distinct from auth.uid() then raise exception 'Cross-account Study write denied';end if;
  end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger study_cutover_decks_delete_manifest before delete on public.decks
 for each row execute function flash_study_batch_private.guard_study_owner_row();
create trigger study_cutover_deck_cards_delete_manifest before delete on public.deck_cards
 for each row execute function flash_study_batch_private.guard_study_owner_row();

-- Observed live primitive: delete from auth.users where id=auth.uid().
-- Proposed wrapper preserves this erasure/FK operation but explicitly
-- verifies existing session and restricts invocation to authenticated.
-- ACL/session behavior changes need separate exact owner approval.
create or replace function public.delete_user_forever() returns void
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare u uuid:=auth.uid(); session_id uuid; tx bigint;
begin
 if u is null then raise exception 'Sign in required';end if;
 begin session_id:=nullif(auth.jwt()->>'session_id','')::uuid;
 exception when invalid_text_representation then raise exception 'Active account session required';end;
 if session_id is null then raise exception 'Active account session required';end if;
 perform flash_study_batch_private.lock_account(u);
 if not exists(select 1 from auth.sessions s where s.id=session_id and s.user_id=u
  and (s.not_after is null or s.not_after>now()))
 then raise exception 'Active account session required';end if;
 -- Parent row lock follows the common account lock; manifest keys captured
 -- before deletion. Real multi-session parent/FK interactions remain untested.
 perform 1 from auth.users where id=u for update;
 if not found then raise exception 'Study account is no longer active';end if;
 tx:=txid_current();
 insert into flash_study_batch_private.delete_permit(tx_id,user_id) values(tx,u);
 insert into flash_study_batch_private.delete_manifest(tx_id,relation,row_key)
 select tx,'decks',jsonb_build_array(d.id::text) from public.decks d where d.user_id=u
 union all select tx,'deck_cards',jsonb_build_array(dc.deck_id::text,dc.card_id::text)
  from public.deck_cards dc join public.decks d on d.id=dc.deck_id where d.user_id=u
 union all select tx,'user_scores',jsonb_build_array(s.user_id::text,s.card_id::text) from public.user_scores s where s.user_id=u
 union all select tx,'study_review_events',jsonb_build_array(e.id::text) from public.study_review_events e where e.user_id=u;
 delete from auth.users where id=u;
 if not found then raise exception 'Account deletion did not remove its subject';end if;
 if exists(select 1 from flash_study_batch_private.delete_manifest where tx_id=tx) then
  raise exception 'Account deletion did not consume its complete manifest';
 end if;
 delete from flash_study_batch_private.delete_permit where tx_id=tx and user_id=u;
 if not found then raise exception 'Account deletion permit cleanup failed';end if;
end $$;
revoke all on function public.delete_user_forever() from public,anon,authenticated,service_role;
grant execute on function public.delete_user_forever() to authenticated;
revoke all on function flash_study_batch_private.lock_account(uuid) from public,anon,authenticated,service_role;
revoke all on function flash_study_batch_private.guard_study_statement() from public,anon,authenticated,service_role;
revoke all on function flash_study_batch_private.guard_study_owner_row() from public,anon,authenticated,service_role;
commit;
