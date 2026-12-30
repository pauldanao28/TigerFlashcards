-- Native differential scenario. No production data; setup already guards DB.
\set ON_ERROR_STOP on
SELECT jsonb_build_array(
 flash_fixture.event(5101,1,2),
 flash_fixture.event(5102,2,25,'known_seed'),
 flash_fixture.event(5103,3,1,'grade','jp_to_en',true,20,4,'2026-12-29T16:01:00.000Z'),
 flash_fixture.event(5104,4,26,'grade','en_to_jp',true,23),
 flash_fixture.event(5105,5,26,'known_seed'),
 flash_fixture.event(5106,6,25,'grade','en_to_jp',false,NULL),
 flash_fixture.event(5107,1,3),
 flash_fixture.event(4999,8,1),
 jsonb_set(flash_fixture.event(5109,9,1,'grade','jp_to_en',true,20,4),'{membershipEpoch}',to_jsonb(flash_fixture.id(3001)::text)),
 flash_fixture.event(5110,10,1,'grade','en_to_jp',true,20,3,'2026-12-29T16:01:00.000Z'),
 flash_fixture.event(5111,11,2,'grade','jp_to_en',false,NULL,3,'2026-12-29T15:59:49.000Z'),
 flash_fixture.event(5112,12,1,'known_seed')
) AS value \gset mixed_
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',flash_fixture.id(1)::text,true) IS NOT NULL;
SELECT public.apply_study_grade_batch(:'mixed_value'::jsonb) AS value \gset first_
RESET ROLE;
SELECT flash_fixture.assert_true(
 (SELECT jsonb_agg(x->>'outcome' ORDER BY ord) FROM jsonb_array_elements(:'first_value'::jsonb->'receipts') WITH ORDINALITY r(x,ord))=
 '["accepted","accepted","accepted","accepted","already-reviewed","accepted","conflict","conflict","conflict","accepted","accepted","already-reviewed"]'::jsonb,
 'mixed original arrival outcomes and cross-card reused sequence');
SELECT flash_fixture.assert_true((SELECT jsonb_agg(x->>'cardId' ORDER BY ord) FROM jsonb_array_elements(:'first_value'::jsonb->'scores') WITH ORDINALITY r(x,ord))=
 jsonb_build_array(flash_fixture.id(102)::text,flash_fixture.id(125)::text,flash_fixture.id(101)::text,flash_fixture.id(126)::text),'score response first-success order');
SELECT flash_fixture.assert_true((SELECT revision=2 FROM flash_study_batch_private.score_epoch WHERE card_id=flash_fixture.id(125)),'seed then grade revision both counted');
SELECT flash_fixture.assert_true((SELECT revision=1 FROM flash_study_batch_private.score_epoch WHERE card_id=flash_fixture.id(126)),'grade then seed already-reviewed does not increment');
SELECT flash_fixture.assert_true((SELECT (scores_json->'jp_to_en'->>'total')::int=5 AND (scores_json->'en_to_jp'->>'total')::int=6 AND reflex_time_total_ms=100 FROM public.user_scores WHERE card_id=flash_fixture.id(125)),'seed no reflex and actual fail applied');
SELECT flash_fixture.assert_true((SELECT count(*)=7 FROM public.study_review_events),'only six real grades plus existing legacy history');
SELECT flash_fixture.assert_true((SELECT count(*)=9 AND count(DISTINCT applied_at)=1 FROM flash_study_batch_private.grade_receipts),'nine immutable receipts same transaction');
SELECT flash_fixture.assert_true((SELECT count(*)=2 FROM public.study_review_events WHERE client_event_id IN(flash_fixture.id(5103),flash_fixture.id(5110)) AND previous_reviewed_at='2026-12-29T15:59:50Z'),'equal timestamps do not become predecessor');
\if :grouped
SELECT flash_fixture.assert_true((SELECT n_tup_upd=4 FROM pg_stat_xact_user_tables WHERE schemaname='public' AND relname='user_scores'),'grouped mixed four score row writes');
SELECT flash_fixture.assert_true((SELECT n_tup_upd=4 FROM pg_stat_xact_user_tables WHERE schemaname='flash_study_batch_private' AND relname='score_epoch'),'grouped mixed four epoch row writes');
\else
SELECT flash_fixture.assert_true((SELECT n_tup_upd=7 FROM pg_stat_xact_user_tables WHERE schemaname='public' AND relname='user_scores'),'original mixed seven score row writes');
SELECT flash_fixture.assert_true((SELECT n_tup_upd=7 FROM pg_stat_xact_user_tables WHERE schemaname='flash_study_batch_private' AND relname='score_epoch'),'original mixed seven epoch row writes');
\endif
COMMIT;

BEGIN;
-- PG17 xact stats may retain prior transaction counters in this backend;
-- compare against the immediately pre-replay values, not an assumed zero.
SELECT coalesce(sum(n_tup_upd) FILTER (WHERE schemaname='public' AND relname='user_scores'),0)::bigint AS scores,
 coalesce(sum(n_tup_upd) FILTER (WHERE schemaname='flash_study_batch_private' AND relname='score_epoch'),0)::bigint AS epochs
 FROM pg_stat_xact_user_tables \gset before_
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',flash_fixture.id(1)::text,true) IS NOT NULL;
SELECT public.apply_study_grade_batch(:'mixed_value'::jsonb) AS value \gset replay_
RESET ROLE;
SELECT flash_fixture.assert_true((SELECT count(*)=9 FROM jsonb_array_elements(:'replay_value'::jsonb->'receipts') x WHERE x->>'outcome'='duplicate'),'lost response replay all durable receipts duplicate');
SELECT flash_fixture.assert_true(:'first_value'::jsonb->'scores'=:'replay_value'::jsonb->'scores','lost response replay final score envelope identical');
SELECT flash_fixture.assert_true((SELECT coalesce(sum(n_tup_upd),0)=:'before_scores'::bigint FROM pg_stat_xact_user_tables WHERE schemaname='public' AND relname='user_scores'),'retry zero score writes');
SELECT flash_fixture.assert_true((SELECT coalesce(sum(n_tup_upd),0)=:'before_epochs'::bigint FROM pg_stat_xact_user_tables WHERE schemaname='flash_study_batch_private' AND relname='score_epoch'),'retry zero epoch writes');
COMMIT;

-- Per-event arithmetic/revision/seed overflow checked even without intermediate
-- persistence. Rollback entire outer function, including earlier receipts/history.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',flash_fixture.id(1)::text,false) IS NOT NULL;
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',
 jsonb_build_array(flash_fixture.event(5120,20,1),flash_fixture.event(5121,21,27))),'Grade counters exhausted','late distinct counter overflow rolls back earlier card');
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',
 jsonb_build_array(flash_fixture.event(5122,22,30),flash_fixture.event(5123,23,30))),'Grade counters exhausted','accumulated same-card counter overflow');
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',
 jsonb_build_array(flash_fixture.event(5124,24,31),flash_fixture.event(5125,25,31))),'Grade revision exhausted','accumulated same-card revision overflow');
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',
 jsonb_build_array(flash_fixture.event(5126,26,32),flash_fixture.event(5127,27,32))),'Reflex counters exhausted','accumulated same-card reflex overflow');
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',
 jsonb_build_array(flash_fixture.event(5128,28,1),flash_fixture.event(5128,29,2))),'Duplicate batch UUID','duplicate UUID entire input rejected before mutation');
RESET ROLE;
SELECT flash_fixture.assert_true((SELECT count(*)=9 FROM flash_study_batch_private.grade_receipts),'failed batches no receipts');
SELECT flash_fixture.assert_true((SELECT count(*)=7 FROM public.study_review_events),'failed batches no history');
SELECT flash_fixture.assert_true((SELECT revision=2 FROM flash_study_batch_private.score_epoch WHERE card_id=flash_fixture.id(101)),'earlier dirty card fully rolled back');

-- Actual history retained across Singapore midnight; unchanged 10-persisted-
-- passes rule can consume these rows. No synthetic seed history increments.
SELECT jsonb_build_array(flash_fixture.event(5200,100,1,'grade','jp_to_en',true,20,3,'2026-12-27T15:59:59.000Z')) ||
 (SELECT jsonb_agg(flash_fixture.event(5200+i,100+i,1,'grade','jp_to_en',true,20,3,
  to_char(('2026-12-27T16:00:00Z'::timestamptz+((i-1)*interval '1 second')) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY i) FROM generate_series(1,10) i)
 AS value \gset streak_
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',flash_fixture.id(1)::text,false) IS NOT NULL;
SELECT public.apply_study_grade_batch(:'streak_value') AS value \gset sg_
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',jsonb_build_array(jsonb_set(flash_fixture.event(5300,200,1),'{account}',to_jsonb(flash_fixture.id(2)::text)))),'Invalid grade event','foreign account input denied');
RESET ROLE;
SELECT flash_fixture.assert_true((SELECT count(*)=1 FROM public.study_review_events WHERE passed AND (reviewed_at AT TIME ZONE 'Asia/Singapore')::date='2026-12-27'),'one pre-midnight pass');
SELECT flash_fixture.assert_true((SELECT count(*)=10 FROM public.study_review_events WHERE passed AND (reviewed_at AT TIME ZONE 'Asia/Singapore')::date='2026-12-28'),'exact ten persisted Singapore day passes');
SELECT flash_fixture.assert_true((SELECT count(*)=20 FROM flash_study_batch_private.grade_receipts),'one receipt per accepted/already-reviewed event, not aggregate');
SELECT flash_fixture.assert_true((SELECT is_priority AND prioritized_at='2026-12-28T00:00:00Z' AND last_reviewed_at='2026-12-28T00:00:00Z' AND scores_json->>'custom'='keep' AND scores_json->'jp_to_en'->>'tag'='preserve' FROM public.user_scores WHERE card_id=flash_fixture.id(101)),'priority/custom/unrelated fields unchanged');

-- Compare these exact stable outputs across fresh original and grouped native
-- fixtures; omit only applied_at wall clock (checked same transaction above).
SELECT 'DIFF_RESULT|'||jsonb_build_object('mixed',:'first_value'::jsonb,'replay',:'replay_value'::jsonb,'sg',:'sg_value'::jsonb,
 'scores',(SELECT jsonb_agg(to_jsonb(s) ORDER BY card_id,user_id) FROM public.user_scores s),
 'epochs',(SELECT jsonb_agg(to_jsonb(e) ORDER BY card_id,user_id) FROM flash_study_batch_private.score_epoch e),
 'receipts',(SELECT jsonb_agg(to_jsonb(r)-'applied_at' ORDER BY event_id,user_id) FROM flash_study_batch_private.grade_receipts r),
 'history',(SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM public.study_review_events h),
 'permit_count',(SELECT count(*) FROM flash_study_batch_private.write_permit))::text;

-- A synthetic veto on the final row flush must fail closed, not silently
-- acknowledge zero affected row. Original inactive body had no row-count
-- test; this additional grouped guard isn't an equivalence assertion.
\if :grouped
CREATE FUNCTION flash_fixture.veto() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.card_id=flash_fixture.id(104) THEN RETURN NULL;END IF;RETURN NEW;END $$;
CREATE TRIGGER fixture_score_veto BEFORE UPDATE ON public.user_scores FOR EACH ROW EXECUTE FUNCTION flash_fixture.veto();
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',flash_fixture.id(1)::text,false) IS NOT NULL;
SELECT flash_fixture.assert_error(format('select public.apply_study_grade_batch(%L::jsonb)',jsonb_build_array(flash_fixture.event(5401,301,1),flash_fixture.event(5402,302,4))),'Canonical Study score flush failed','final dirty row veto rolls back earlier writes/history/receipts');
RESET ROLE;
SELECT flash_fixture.assert_true((SELECT count(*)=20 FROM flash_study_batch_private.grade_receipts),'veto leaves durable receipts unchanged');
SELECT flash_fixture.assert_true((SELECT count(*)=18 FROM public.study_review_events),'veto leaves durable history unchanged');
DROP TRIGGER fixture_score_veto ON public.user_scores;
\endif
