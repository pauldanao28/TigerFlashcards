-- Additive owner-only rescue round journal; release gate required before apply.
begin;
-- Each finalized round has 0–10 unique completed IDs and 0–10 wrong selections.
-- Abandoned rounds may contain genuine wrong selections but no completed IDs.
create function public.weak_rescue_payload_valid(p_completed uuid[],p_wrong jsonb) returns boolean
language plpgsql immutable security invoker set search_path=pg_catalog as $$
declare v jsonb; seen uuid[]:='{}'; c uuid; choice text;
begin
  if p_completed is null or p_wrong is null or jsonb_typeof(p_wrong) is distinct from 'array'
    or cardinality(p_completed)>10 or array_position(p_completed,null) is not null
    or jsonb_array_length(p_wrong)>10 or octet_length(p_wrong::text)>12000 then return false; end if;
  if cardinality(p_completed)<>(select count(distinct x) from unnest(p_completed) x) then return false; end if;
  for v in select value from jsonb_array_elements(p_wrong) loop
    if jsonb_typeof(v) is distinct from 'object' or not (v ?& array['card_id','choice'])
      or (select count(*) from jsonb_object_keys(v))<>2
      or jsonb_typeof(v->'card_id') is distinct from 'string'
      or jsonb_typeof(v->'choice') is distinct from 'string' then return false; end if;
    c:=(v->>'card_id')::uuid; choice:=v->>'choice';
    if c=any(seen) or char_length(choice)<1 or char_length(choice)>200
      or choice<>btrim(choice) then return false; end if;
    seen:=array_append(seen,c);
  end loop;
  return true;
exception when invalid_text_representation then return false;
end $$;
create table public.weak_rescue_rounds(
  user_id uuid not null references auth.users(id) on delete cascade,
  round_id uuid not null,
  study_date date not null,
  completed_card_ids uuid[] not null default '{}',
  wrong_pairs jsonb not null default '[]',
  created_at timestamptz not null default now(),
  primary key(user_id,round_id),
  check(public.weak_rescue_payload_valid(completed_card_ids,wrong_pairs)),
  check(cardinality(completed_card_ids)>0 or jsonb_array_length(wrong_pairs)>0)
);
create index weak_rescue_rounds_user_day on public.weak_rescue_rounds(user_id,study_date);
alter table public.weak_rescue_rounds enable row level security;
revoke all on public.weak_rescue_rounds from public,anon,authenticated;
grant select on public.weak_rescue_rounds to authenticated;
grant insert(user_id,round_id,study_date,completed_card_ids,wrong_pairs) on public.weak_rescue_rounds to authenticated;
create policy weak_rescue_read_owner on public.weak_rescue_rounds for select to authenticated
  using(user_id=(select auth.uid()));
create policy weak_rescue_insert_owner on public.weak_rescue_rounds for insert to authenticated
  with check(user_id=(select auth.uid()) and study_date<=(now() at time zone 'Asia/Singapore')::date);
-- No UPDATE/DELETE grants: finalized round retries ignore existing duplicate UUID.
-- Existing struggle history, scores, streaks, rewards and existing count RPC unchanged.
-- Reuse exactly the current quiz's valid score/card join, preserving access RLS.
create function public.weak_rescue_progress(p_today date)
returns table(eligible_ids uuid[],completed_ids uuid[])
language sql stable security invoker set search_path=public,pg_temp as $$
  -- Start from the requested day's small rescue/struggle rows. Membership
  -- existence is checked for those candidate IDs, not a full deck CTE.
  with eligible as (
    select distinct ds.card_id from public.daily_struggles ds
    where ds.user_id=(select auth.uid()) and ds.struggle_date=p_today
      and ds.fail_count>=3 and ds.cleared_at is null
      and exists(
        select 1 from public.user_scores us join public.master_cards mc on mc.id=us.card_id
        where us.user_id=(select auth.uid()) and us.card_id=ds.card_id
      )
  ), completed as (
    select distinct c.card_id from public.weak_rescue_rounds r
    cross join lateral unnest(r.completed_card_ids) as c(card_id)
    where r.user_id=(select auth.uid()) and r.study_date=p_today
      and exists(
        select 1 from public.user_scores us join public.master_cards mc on mc.id=us.card_id
        where us.user_id=(select auth.uid()) and us.card_id=c.card_id
      )
  )
  select coalesce((select array_agg(card_id order by card_id) from eligible),'{}'::uuid[]),
         coalesce((select array_agg(card_id order by card_id) from completed),'{}'::uuid[])
$$;
create function public.weak_rescue_recurring(p_today date)
returns table(card_id uuid,japanese text,reading text,english text,choice text,attempts bigint,last_day date)
language sql stable security invoker set search_path=public,pg_temp as $$
  with pairs as (
    select (p->>'card_id')::uuid as card_id,p->>'choice' as choice,r.study_date
    from public.weak_rescue_rounds r cross join lateral jsonb_array_elements(r.wrong_pairs) p
    where r.user_id=(select auth.uid()) and r.study_date between p_today-29 and p_today
  ), repeated as (
    select pairs.card_id,pairs.choice,count(*) attempts,max(study_date) last_day
    from pairs group by pairs.card_id,pairs.choice having count(*)>=2
  )
  select r.card_id,mc.japanese::text,mc.reading::text,mc.english::text,r.choice,r.attempts,r.last_day
  from repeated r join public.master_cards mc on mc.id=r.card_id
  where exists(select 1 from public.user_scores us where us.user_id=(select auth.uid()) and us.card_id=r.card_id)
  order by r.attempts desc,r.last_day desc,r.card_id,r.choice limit 12
$$;
revoke all on function public.weak_rescue_payload_valid(uuid[],jsonb),public.weak_rescue_progress(date),public.weak_rescue_recurring(date) from public,anon;
grant execute on function public.weak_rescue_payload_valid(uuid[],jsonb),public.weak_rescue_progress(date),public.weak_rescue_recurring(date) to authenticated;
commit;
