-- Recover missed streak increments using recorded, successful Study reviews.
-- Never guess a missing day: each recovered date must have at least 10 passes.
-- Existing streak history predates study_review_events, so the profile's saved
-- last_review_date and streak_count are the trusted starting point.
create or replace function public.reconcile_study_streak()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := (select auth.uid());
  v_last date;
  v_streak integer;
  v_day date;
  v_today date := (now() at time zone 'Asia/Singapore')::date;
begin
  if v_user is null then raise exception 'Sign in required'; end if;

  select last_review_date, coalesce(streak_count, 0)
    into v_last, v_streak
    from public.profiles
    where id = v_user
    for update;
  if not found then raise exception 'Profile not found'; end if;

  for v_day in
    select (reviewed_at at time zone 'Asia/Singapore')::date as study_day
    from public.study_review_events
    where user_id = v_user
      and (v_last is null or (reviewed_at at time zone 'Asia/Singapore')::date > v_last)
      and (reviewed_at at time zone 'Asia/Singapore')::date <= v_today
    group by study_day
    having count(*) filter (where passed) >= 10
    order by study_day
  loop
    if v_last is null then
      v_streak := 1;
    elsif v_day = v_last + 1 then
      v_streak := v_streak + 1;
    else
      -- Missing proof for an intervening date. Do not rewrite past history.
      exit;
    end if;
    v_last := v_day;
  end loop;

  update public.profiles
  set streak_count = v_streak, last_review_date = v_last
  where id = v_user
    and (last_review_date is distinct from v_last
         or streak_count is distinct from v_streak);

  return v_streak;
end;
$$;

revoke all on function public.reconcile_study_streak() from public, anon;
grant execute on function public.reconcile_study_streak() to authenticated;
