-- DRAFT ONLY. Do not run against production or auto-discover as a migration.
-- Exact additive migration must pass isolated RLS/CAS validation and owner release gate.
begin;
create table public.read_aloud_sync_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  schema_version smallint not null default 1 check (schema_version = 1),
  revision bigint not null default 1 check (revision between 1 and 9007199254740991),
  state jsonb not null,
  constraint read_aloud_sync_payload_shape check (
    (jsonb_typeof(state) = 'object' and state->'version' = '1'::jsonb
      and jsonb_typeof(state->'passages') = 'object'
      and jsonb_typeof(state->'tombstones') = 'object'
      and jsonb_typeof(state->'ackThrough') = 'object'
      and jsonb_typeof(state->'active') in ('null','string')
      and case when jsonb_typeof(state->'shelf') = 'array'
        then jsonb_array_length(state->'shelf') <= 5 else false end
      and octet_length(state::text) <= 262144) is true
  )
);
alter table public.read_aloud_sync_state enable row level security;
revoke all on table public.read_aloud_sync_state from public, anon, authenticated;
grant select, insert on table public.read_aloud_sync_state to authenticated;
grant update (revision, state) on table public.read_aloud_sync_state to authenticated;
create policy read_aloud_sync_select_own on public.read_aloud_sync_state
  for select to authenticated using ((select auth.uid()) = user_id);
create policy read_aloud_sync_insert_own on public.read_aloud_sync_state
  for insert to authenticated with check ((select auth.uid()) = user_id and revision = 1);
create policy read_aloud_sync_update_own on public.read_aloud_sync_state
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
commit;
