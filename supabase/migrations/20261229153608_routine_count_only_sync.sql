-- Additive count-only owner tables/functions. No existing schema objects altered.
begin;
create table public.routine_count_receipts(
 user_id uuid not null references auth.users(id) on delete cascade,
 source text not null check(source in ('kana','speed_match','survival','kanji_rain','grammar_quiz','grammar_lesson','sentence_read','conversation_jp_en','reader','read_aloud_understood','listening_quiz','listen_pick','watch','conversation_en_jp','sentence_speak','read_aloud_repeat','real_life')),
 unit_id text not null check(char_length(unit_id) between 1 and 240 and unit_id !~ '[[:cntrl:]]'),
 study_date date not null,
 primary key(user_id,source,unit_id)
);
create index routine_count_receipts_day on public.routine_count_receipts(user_id,study_date);
alter table public.routine_count_receipts enable row level security;
revoke all on public.routine_count_receipts from public,anon,authenticated;
grant select,insert on public.routine_count_receipts to authenticated;
create policy routine_count_receipt_read on public.routine_count_receipts for select to authenticated using((select auth.uid())=user_id);
create policy routine_count_receipt_insert on public.routine_count_receipts for insert to authenticated with check((select auth.uid())=user_id and study_date<=(now() at time zone 'Asia/Singapore')::date);

create table public.routine_count_targets(
 user_id uuid primary key references auth.users(id) on delete cascade,
 revision bigint not null default 1 check(revision between 1 and 9007199254740991),
 vocabulary smallint not null check(vocabulary between 0 and 100),
 grammar smallint not null check(grammar between 0 and 100),
 reading smallint not null check(reading between 0 and 100),
 listening smallint not null check(listening between 0 and 100),
 speaking smallint not null check(speaking between 0 and 100)
);
alter table public.routine_count_targets enable row level security;
revoke all on public.routine_count_targets from public,anon,authenticated;
grant select,insert on public.routine_count_targets to authenticated;
grant update(revision,vocabulary,grammar,reading,listening,speaking) on public.routine_count_targets to authenticated;
create policy routine_count_targets_read on public.routine_count_targets for select to authenticated using((select auth.uid())=user_id);
create policy routine_count_targets_insert on public.routine_count_targets for insert to authenticated with check((select auth.uid())=user_id and revision=1);
create policy routine_count_targets_update on public.routine_count_targets for update to authenticated using((select auth.uid())=user_id) with check((select auth.uid())=user_id);

-- Read summary from existing immutable Study/Reflex grade events and finalized
-- rescue rounds. No duplicate grade/score writes. Pending queue IDs must be
-- independently reconciled against server receipts in the next client slice.
create function public.routine_count_summary(p_day date)
returns table(vocabulary bigint,grammar bigint,reading bigint,listening bigint,speaking bigint)
language sql stable security invoker set search_path=pg_catalog as $$
 with receipt_counts as (
  select
   count(*) filter(where source in ('kana','speed_match','survival','kanji_rain')) as vocabulary,
   count(*) filter(where source in ('grammar_quiz','grammar_lesson')) as grammar,
   count(*) filter(where source in ('sentence_read','conversation_jp_en','reader','read_aloud_understood')) as reading,
   count(*) filter(where source in ('listening_quiz','listen_pick','watch')) as listening,
   count(*) filter(where source in ('conversation_en_jp','sentence_speak','read_aloud_repeat','real_life')) as speaking
  from public.routine_count_receipts where user_id=(select auth.uid()) and study_date=p_day
 ), grades as (
  select count(*) as n from public.study_review_events
  where user_id=(select auth.uid())
  and reviewed_at >= (p_day::timestamp at time zone 'Asia/Singapore')
  and reviewed_at < ((p_day+1)::timestamp at time zone 'Asia/Singapore')
 ), rescue as (
  select coalesce(sum(cardinality(completed_card_ids)),0)::bigint as n
  from public.weak_rescue_rounds where user_id=(select auth.uid()) and study_date=p_day
 )
 select receipt_counts.vocabulary + grades.n + rescue.n,receipt_counts.grammar,receipt_counts.reading,receipt_counts.listening,receipt_counts.speaking from receipt_counts,grades,rescue
$$;
revoke all on function public.routine_count_summary(date) from public,anon,authenticated;
grant execute on function public.routine_count_summary(date) to authenticated;
-- A single bounded transactional append returns canonical IDs/dates, including
-- duplicates recorded on an earlier day. No updates or per-tap writes.
create function public.routine_count_append(p_rows jsonb)
returns table(source text,unit_id text,study_date date)
language plpgsql security invoker set search_path=pg_catalog as $$
declare u uuid:=auth.uid(); n integer;
begin
 if u is null or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Invalid count batch'; end if;
 n:=jsonb_array_length(p_rows);
 if n not between 1 and 50 or octet_length(p_rows::text)>32768 then raise exception 'Invalid count batch size'; end if;
 if exists(select 1 from jsonb_array_elements(p_rows) j
 where jsonb_typeof(j) is distinct from 'object' or not(j ?& array['source','unit_id','study_date'])
 or (select count(*) from jsonb_object_keys(j))<>3
 or jsonb_typeof(j->'source') is distinct from 'string'
 or jsonb_typeof(j->'unit_id') is distinct from 'string'
 or jsonb_typeof(j->'study_date') is distinct from 'string'
 or j->>'study_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') then raise exception 'Invalid count row';end if;
 if n<>(select count(distinct (j->>'source',j->>'unit_id')) from jsonb_array_elements(p_rows) j) then raise exception 'Duplicate batch identity';end if;
 insert into public.routine_count_receipts(user_id,source,unit_id,study_date)
 select u,j->>'source',j->>'unit_id',(j->>'study_date')::date from jsonb_array_elements(p_rows) j
 on conflict on constraint routine_count_receipts_pkey do nothing;
 return query select r.source,r.unit_id,r.study_date from public.routine_count_receipts r
 join jsonb_array_elements(p_rows) j on r.source=j->>'source' and r.unit_id=j->>'unit_id'
 where r.user_id=u;
end $$;
revoke all on function public.routine_count_append(jsonb) from public,anon,authenticated;
grant execute on function public.routine_count_append(jsonb) to authenticated;

-- Read summary and pending reconciliation in one consistent statement. Match
-- canonical completion IDs even if their true day precedes local replay.
create function public.routine_count_sync_snapshot(p_day date,p_receipts jsonb,p_reviews uuid[],p_rescue uuid[])
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare u uuid:=auth.uid(); result jsonb;
begin
 if u is null or p_day is null or p_day>(now() at time zone 'Asia/Singapore')::date
 or jsonb_typeof(p_receipts) is distinct from 'array' or jsonb_array_length(p_receipts)>100
 or octet_length(p_receipts::text)>65536
 or p_reviews is null or cardinality(p_reviews)>100 or p_rescue is null or cardinality(p_rescue)>100
 then raise exception 'Invalid count snapshot';end if;
 select jsonb_build_object(
  'counts',(select to_jsonb(s) from public.routine_count_summary(p_day) s),
  'receipts',coalesce((select jsonb_agg(jsonb_build_object('source',r.source,'unit_id',r.unit_id,'study_date',r.study_date)) from public.routine_count_receipts r where r.user_id=u and exists(select 1 from jsonb_array_elements(p_receipts) j where r.source=j->>'source' and r.unit_id=j->>'unit_id')),'[]'::jsonb),
  'reviews',coalesce((select jsonb_agg(e.client_event_id) from public.study_review_events e where e.user_id=u and e.client_event_id=any(p_reviews)),'[]'::jsonb),
  'rescue',coalesce((select jsonb_agg(r.round_id) from public.weak_rescue_rounds r where r.user_id=u and r.round_id=any(p_rescue)),'[]'::jsonb),
  'targets',(select to_jsonb(t)-'user_id' from public.routine_count_targets t where t.user_id=u)
 ) into result;
 return result;
end $$;
revoke all on function public.routine_count_sync_snapshot(date,jsonb,uuid[],uuid[]) from public,anon,authenticated;
grant execute on function public.routine_count_sync_snapshot(date,jsonb,uuid[],uuid[]) to authenticated;
commit;
