-- Synthetic native fixture only. Run only in marked disposable loopback DB.
\set ON_ERROR_STOP on
DO $$
BEGIN
 IF current_database()<>'flash_grouped_fixture'
 OR pg_catalog.shobj_description((select oid from pg_catalog.pg_database where datname=current_database()),'pg_database') IS DISTINCT FROM 'FLASH_GROUPED_REVIEW_DUMMY_ONLY'
 OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
 THEN RAISE EXCEPTION 'Grouped Study fixture requires marked loopback database';END IF;
END $$;
 create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
 create table public.master_cards(id uuid primary key);
 create table public.decks(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,title text not null,is_public boolean default false,is_default boolean default false,created_at timestamptz default now());
 create table public.deck_cards(deck_id uuid references public.decks(id) on delete cascade,card_id uuid references public.master_cards(id) on delete cascade,added_at timestamptz default now(),primary key(deck_id,card_id));
 create table public.user_scores(user_id uuid references auth.users(id) on delete cascade,card_id uuid references public.master_cards(id) on delete cascade,scores_json jsonb,
 last_reviewed_at timestamptz default now(),updated_at timestamptz default now(),is_priority bool not null default false,prioritized_at timestamptz,
 reflex_time_total_ms bigint not null default 0,reflex_attempts int not null default 0,primary key(user_id,card_id));
 create table public.study_review_events(id bigint generated always as identity primary key,user_id uuid references auth.users(id) on delete cascade,
 card_id uuid,direction text check(direction in ('jp_to_en','en_to_jp')),passed bool,reviewed_at timestamptz default now(),previous_reviewed_at timestamptz,client_event_id uuid);
 create unique index study_review_events_user_client_event_id on public.study_review_events(user_id,client_event_id) where client_event_id is not null;
 alter table public.decks enable row level security;alter table public.deck_cards enable row level security;alter table public.user_scores enable row level security;alter table public.study_review_events enable row level security;
 create policy decks_own on public.decks for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
 create policy cards_own on public.deck_cards for all to authenticated using(exists(select 1 from public.decks d where d.id=deck_id and d.user_id=auth.uid()));
 create policy scores_own on public.user_scores for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
 create policy events_own on public.study_review_events for select to authenticated using(user_id=auth.uid());
 grant all on public.decks,public.deck_cards,public.user_scores to authenticated;grant select on public.study_review_events to authenticated;
\ir ../docs/study-grade-batch-preparatory.draft.sql
CREATE SCHEMA flash_fixture;
REVOKE ALL ON SCHEMA flash_fixture FROM PUBLIC;
CREATE FUNCTION flash_fixture.id(n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION flash_fixture.stat(p bigint,f bigint,t bigint,pc integer) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object('pass',p,'fail',f,'total',t,'percent',pc)
$$;
CREATE FUNCTION flash_fixture.event(n bigint,seqno bigint,ci integer,kind text DEFAULT 'grade',
 direction text DEFAULT 'jp_to_en',passed boolean DEFAULT true,reflex bigint DEFAULT 20,
 di integer DEFAULT 3,when_at text DEFAULT '2026-12-29T16:00:00.000Z',device bigint DEFAULT 11)
 RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object('account',flash_fixture.id(1)::text,'eventId',flash_fixture.id(n)::text,
 'deviceId',flash_fixture.id(device)::text,'seq',seqno,'deckId',flash_fixture.id(di)::text,'cardId',flash_fixture.id(100+ci)::text,
 'membershipEpoch',flash_fixture.id(di*1000+ci)::text,'scoreEpoch',flash_fixture.id(5000+ci)::text,'reviewedAt',when_at,
 'action',CASE WHEN kind='known_seed' THEN jsonb_build_object('kind',kind) ELSE
 jsonb_build_object('kind',kind,'direction',direction,'passed',passed)||CASE WHEN reflex IS NOT NULL THEN jsonb_build_object('reflexMs',reflex) ELSE '{}'::jsonb END END)
$$;
CREATE FUNCTION flash_fixture.assert_true(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL %',label;END IF; RAISE NOTICE 'PASS %',label;END $$;
CREATE FUNCTION flash_fixture.assert_error(stmt text,needle text,label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE observed text;
BEGIN
 BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS observed=MESSAGE_TEXT;END;
 IF observed IS NULL OR strpos(lower(observed),lower(needle))=0 THEN RAISE EXCEPTION 'FAIL % expected %, got %',label,needle,observed;END IF;
 RAISE NOTICE 'PASS %',label;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA flash_fixture FROM PUBLIC;
GRANT USAGE ON SCHEMA flash_fixture TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA flash_fixture TO authenticated;

INSERT INTO auth.users VALUES(flash_fixture.id(1)),(flash_fixture.id(2));
INSERT INTO public.master_cards SELECT flash_fixture.id(100+i) FROM generate_series(1,32) i;
INSERT INTO public.decks(id,user_id,title) VALUES(flash_fixture.id(3),flash_fixture.id(1),'Own A'),
 (flash_fixture.id(4),flash_fixture.id(1),'Own B'),(flash_fixture.id(5),flash_fixture.id(2),'Foreign');
INSERT INTO public.deck_cards(deck_id,card_id) SELECT flash_fixture.id(3),flash_fixture.id(100+i) FROM generate_series(1,32) i;
INSERT INTO public.deck_cards(deck_id,card_id) VALUES(flash_fixture.id(4),flash_fixture.id(101)),(flash_fixture.id(5),flash_fixture.id(101));
INSERT INTO public.user_scores(user_id,card_id,scores_json,is_priority,prioritized_at,last_reviewed_at,updated_at,reflex_time_total_ms,reflex_attempts)
 SELECT flash_fixture.id(1),flash_fixture.id(100+i),
 jsonb_build_object('jp_to_en',CASE WHEN i IN (25,26) THEN flash_fixture.stat(0,0,0,0)
   WHEN i=27 THEN flash_fixture.stat(0,0,9007199254740991,0)
   WHEN i=30 THEN flash_fixture.stat(0,0,9007199254740990,0)
   ELSE flash_fixture.stat(8,2,10,80) END || jsonb_build_object('tag','preserve'),
 'en_to_jp',flash_fixture.stat(0,0,0,0),'custom','keep'),true,
 '2026-12-28T00:00:00Z','2026-12-28T00:00:00Z','2026-12-28T00:00:00Z',
 CASE WHEN i=28 THEN 9007199254740991 WHEN i=32 THEN 9007199254740971 ELSE 100 END,2
 FROM generate_series(1,32) i;
INSERT INTO public.study_review_events(user_id,card_id,direction,passed,reviewed_at,client_event_id)
 VALUES(flash_fixture.id(1),flash_fixture.id(101),'jp_to_en',true,'2026-12-29T15:59:50Z',flash_fixture.id(4999));

-- All variants start with same synthetic structures and seed rows. Legacy
-- control intentionally lacks future boundary triggers (models existing writer).
INSERT INTO flash_study_batch_private.account_mode(user_id,mode,mode_epoch,legacy_drained_at,boundary_verified_at,boundary_revision)
 VALUES(flash_fixture.id(1),'batch',flash_fixture.id(8),'2026-12-28T00:00:00Z','2026-12-28T00:00:00Z','fixture');
INSERT INTO flash_study_batch_private.membership_epoch
 SELECT flash_fixture.id(1),flash_fixture.id(3),flash_fixture.id(100+i),flash_fixture.id(8),flash_fixture.id(3000+i)
 FROM generate_series(1,32) i;
INSERT INTO flash_study_batch_private.membership_epoch VALUES(flash_fixture.id(1),flash_fixture.id(4),flash_fixture.id(101),flash_fixture.id(8),flash_fixture.id(4001));
INSERT INTO flash_study_batch_private.score_epoch(user_id,card_id,mode_epoch,score_epoch,revision)
 SELECT flash_fixture.id(1),flash_fixture.id(100+i),flash_fixture.id(8),flash_fixture.id(5000+i),
 CASE WHEN i=29 THEN 9007199254740991 WHEN i=31 THEN 9007199254740990 ELSE 0 END FROM generate_series(1,32) i;

\if :legacy
-- Exact legacy queued function from 41253bc36cdae3015e2c7ce7885d792103472855
-- (only function/ACL extracted; exact index already in fixture schema).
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

\else
\ir ../docs/study-grade-batch-boundary.draft.sql
\if :grouped
\ir ../docs/study-grade-batch-grouped.draft.sql
\endif
\endif
