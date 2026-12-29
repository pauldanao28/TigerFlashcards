-- Additive owner-only active routine time sync; release gate required before apply.
begin;
-- New function validates only the bounded private daily payload. No SECURITY DEFINER.
create function public.routine_sync_day_valid(p_day date,p_sessions jsonb) returns boolean
language plpgsql stable security invoker set search_path = pg_catalog as $$
declare
  s jsonb; i jsonb; seen text[] := '{}'; sk text; sid text;
  lo numeric; hi numeric; started numeric; a numeric; b numeric; prev numeric;
begin
  if p_day is null or jsonb_typeof(p_sessions) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_sessions)>512 or octet_length(p_sessions::text)>262144 then return false; end if;
  lo:=extract(epoch from (p_day::timestamp at time zone 'Asia/Singapore'))*1000;
  hi:=lo+86400000;
  if lo>extract(epoch from now())*1000+5000 then return false; end if;
  for s in select value from jsonb_array_elements(p_sessions) loop
    if jsonb_typeof(s) is distinct from 'object' or not (s ?& array['id','skill','started','intervals']) or (select count(*) from jsonb_object_keys(s))<>4 then return false; end if;
    sid:=s->>'id';sk:=s->>'skill';
    if sid is null or sid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or sid=any(seen) then return false; end if;
    seen:=array_append(seen,sid);
    if sk is null or sk not in ('vocabulary','grammar','reading','listening','speaking') then return false; end if;
    if jsonb_typeof(s->'started') is distinct from 'number' or jsonb_typeof(s->'intervals') is distinct from 'array' then return false; end if;
    started:=(s->>'started')::numeric;
    if started<lo-900000 or started>=hi or jsonb_array_length(s->'intervals') not between 1 and 256 then return false; end if;
    prev:=lo;
    for i in select value from jsonb_array_elements(s->'intervals') loop
      if jsonb_typeof(i) is distinct from 'object' or (select count(*) from jsonb_object_keys(i))<>2 or jsonb_typeof(i->'start') is distinct from 'number' or jsonb_typeof(i->'end') is distinct from 'number' then return false; end if;
      a:=(i->>'start')::numeric;b:=(i->>'end')::numeric;
      if a<lo or a<started or a<prev or b<=a or b>hi or b>started+901000 or b>extract(epoch from now())*1000+5000 then return false; end if;
      prev:=b;
    end loop;
  end loop;
  return true;
exception when others then return false;
end $$;
revoke all on function public.routine_sync_day_valid(date,jsonb) from public,anon,authenticated;
grant execute on function public.routine_sync_day_valid(date,jsonb) to authenticated;

create table public.routine_sync_days (
  user_id uuid not null references auth.users(id) on delete cascade,
  study_date date not null,
  revision bigint not null default 1 check(revision between 1 and 9007199254740991),
  sessions jsonb not null check(public.routine_sync_day_valid(study_date,sessions)),
  primary key(user_id,study_date)
);
alter table public.routine_sync_days enable row level security;
revoke all on table public.routine_sync_days from public,anon,authenticated;
grant select,insert on table public.routine_sync_days to authenticated;
grant update(revision,sessions) on table public.routine_sync_days to authenticated;
create policy routine_days_select_own on public.routine_sync_days for select to authenticated using((select auth.uid())=user_id);
create policy routine_days_insert_own on public.routine_sync_days for insert to authenticated with check((select auth.uid())=user_id and revision=1);
create policy routine_days_update_own on public.routine_sync_days for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);

create table public.routine_sync_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 1 check(revision between 1 and 9007199254740991),
  vocabulary smallint not null check(vocabulary between 0 and 60),
  grammar smallint not null check(grammar between 0 and 60),
  reading smallint not null check(reading between 0 and 60),
  listening smallint not null check(listening between 0 and 60),
  speaking smallint not null check(speaking between 0 and 60)
);
alter table public.routine_sync_settings enable row level security;
revoke all on table public.routine_sync_settings from public,anon,authenticated;
grant select,insert on table public.routine_sync_settings to authenticated;
grant update(revision,vocabulary,grammar,reading,listening,speaking) on table public.routine_sync_settings to authenticated;
create policy routine_settings_select_own on public.routine_sync_settings for select to authenticated using((select auth.uid())=user_id);
create policy routine_settings_insert_own on public.routine_sync_settings for insert to authenticated with check((select auth.uid())=user_id and revision=1);
create policy routine_settings_update_own on public.routine_sync_settings for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);
commit;
