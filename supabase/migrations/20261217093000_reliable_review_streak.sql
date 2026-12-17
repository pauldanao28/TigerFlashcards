-- Apply BEFORE deploying the Study client changes.
-- Idempotent review events preserve their original study date across offline retries.
ALTER TABLE public.study_review_events
  ADD COLUMN IF NOT EXISTS client_event_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS study_review_events_user_client_event_id
  ON public.study_review_events(user_id, client_event_id)
  WHERE client_event_id IS NOT NULL;

-- Separate endpoint so the original three-argument RPC remains compatible
-- with already-deployed mobile PWAs during rollout.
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
REVOKE ALL ON FUNCTION public.record_study_review_queued(uuid,text,boolean,uuid,timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_study_review_queued(uuid,text,boolean,uuid,timestamptz) TO authenticated;

-- A daily goal must be backed by ten successfully recorded Passes.
-- A date gap resets the streak to one, never continues the earlier run.
-- The saved last_review_date remains the trusted historical baseline.
CREATE OR REPLACE FUNCTION public.reconcile_study_streak()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := auth.uid();
  v_last date;
  v_count integer;
  v_day date;
  v_today date := (now() AT TIME ZONE 'Asia/Singapore')::date;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in required'; END IF;
  SELECT last_review_date, coalesce(streak_count, 0)
    INTO v_last, v_count FROM public.profiles
    WHERE id = v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;

  FOR v_day IN
    SELECT (reviewed_at AT TIME ZONE 'Asia/Singapore')::date AS study_day
    FROM public.study_review_events
    WHERE user_id = v_user
      AND (v_last IS NULL OR (reviewed_at AT TIME ZONE 'Asia/Singapore')::date > v_last)
      AND (reviewed_at AT TIME ZONE 'Asia/Singapore')::date <= v_today
    GROUP BY study_day
    HAVING count(*) FILTER (WHERE passed) >= 10
    ORDER BY study_day
  LOOP
    v_count := CASE WHEN v_last = v_day - 1 THEN v_count + 1 ELSE 1 END;
    v_last := v_day;
  END LOOP;

  -- Streak is broken after missing an entire Singapore calendar day.
  -- Yesterday still qualifies as active so today's goal can extend it.
  IF v_last IS NULL OR v_last < v_today - 1 THEN
    v_count := 0;
  END IF;
  UPDATE public.profiles
    SET streak_count = v_count, last_review_date = v_last
    WHERE id = v_user AND
      (streak_count IS DISTINCT FROM v_count OR last_review_date IS DISTINCT FROM v_last);
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.reconcile_study_streak() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_study_streak() TO authenticated;

-- This RPC is called only after an actual Pass. Prevent arbitrary credit for
-- a day that hasn't been backed by ten persisted review events.
CREATE OR REPLACE FUNCTION public.update_streak(target_user_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'Asia/Singapore')::date;
  v_qualified boolean;
BEGIN
  IF v_user IS NULL OR v_user <> target_user_id THEN
    RAISE EXCEPTION 'Not permitted to update another account';
  END IF;
  SELECT count(*) >= 10 INTO v_qualified
  FROM public.study_review_events
  WHERE user_id = v_user AND passed
    AND (reviewed_at AT TIME ZONE 'Asia/Singapore')::date = v_today;
  IF NOT v_qualified THEN
    RAISE EXCEPTION 'Daily streak not yet verified: 10 recorded passes required';
  END IF;
  -- The date of each saved review (not upload time) is used by reconciliation.
  RETURN public.reconcile_study_streak();
END;
$$;
REVOKE ALL ON FUNCTION public.update_streak(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_streak(uuid) TO authenticated;
