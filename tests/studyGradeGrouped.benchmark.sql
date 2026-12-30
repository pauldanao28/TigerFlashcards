-- Native matched synthetic WAL: 20 accepted grades, fresh DB per mode/workload.
-- Original/grouped exact boundary+fixture identical; modeled legacy control
-- uses exact old queued review plus one score UPDATE and one review call per
-- grade, no future boundary guards. This is WAL, not physical disk I/O.
\set ON_ERROR_STOP on
SELECT jsonb_agg(flash_fixture.event(6000+i,i,
 CASE :'workload' WHEN 'same' THEN 1 WHEN 'distinct' THEN i ELSE ((i-1)%5)+1 END,
 'grade',CASE WHEN :'workload'='mixed' AND i%2=0 THEN 'en_to_jp' ELSE 'jp_to_en' END,
 NOT(:'workload'='mixed' AND i%4=0),
 CASE WHEN :'workload'='mixed' AND i%4=0 THEN NULL ELSE 20 END,3,
 to_char(('2026-12-29T16:10:00Z'::timestamptz+(i*interval '1 second')) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY i) AS value
FROM generate_series(1,20) i \gset bench_
CHECKPOINT;
SELECT pg_current_wal_insert_lsn() AS value \gset begin_
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',flash_fixture.id(1)::text,false) IS NOT NULL;
\if :legacy
-- Modeled old client absolute score setter evaluated per grade from exact
-- current score in fixture; two autocommit operations per event, original
-- queued review function unchanged. No receipts/epochs in legacy mode.
SELECT command FROM (
 SELECT ord,1 AS operation,format(
 'UPDATE public.user_scores SET scores_json=jsonb_set(scores_json,ARRAY[%L],(scores_json->%L)||jsonb_build_object(''pass'',(scores_json->%L->>''pass'')::bigint+%s,''fail'',(scores_json->%L->>''fail'')::bigint+%s,''total'',(scores_json->%L->>''total'')::bigint+1,''percent'',round(((scores_json->%L->>''pass'')::numeric+%s)*100/((scores_json->%L->>''total'')::numeric+1)))),reflex_time_total_ms=reflex_time_total_ms+%s,reflex_attempts=reflex_attempts+%s,updated_at=greatest(updated_at,%L::timestamptz) WHERE user_id=%L::uuid AND card_id=%L::uuid;',
 e->'action'->>'direction',e->'action'->>'direction',e->'action'->>'direction',CASE WHEN (e->'action'->>'passed')::boolean THEN 1 ELSE 0 END,
 e->'action'->>'direction',CASE WHEN (e->'action'->>'passed')::boolean THEN 0 ELSE 1 END,e->'action'->>'direction',e->'action'->>'direction',
 CASE WHEN (e->'action'->>'passed')::boolean THEN 1 ELSE 0 END,e->'action'->>'direction',coalesce((e->'action'->>'reflexMs')::bigint,0),
 CASE WHEN e->'action' ? 'reflexMs' THEN 1 ELSE 0 END,e->>'reviewedAt',e->>'account',e->>'cardId') AS command
 FROM jsonb_array_elements(:'bench_value'::jsonb) WITH ORDINALITY r(e,ord)
 UNION ALL
 SELECT ord,2,format('SELECT public.record_study_review_queued(%L::uuid,%L,%L::boolean,%L::uuid,%L::timestamptz);',
 e->>'cardId',e->'action'->>'direction',e->'action'->>'passed',e->>'eventId',e->>'reviewedAt')
 FROM jsonb_array_elements(:'bench_value'::jsonb) WITH ORDINALITY r(e,ord)
) commands ORDER BY ord,operation \gexec
\else
BEGIN;
SELECT public.apply_study_grade_batch(:'bench_value'::jsonb) AS value \gset result_
RESET ROLE;
SELECT 'SCORE_UPDATES|'||n_tup_upd FROM pg_stat_xact_user_tables WHERE schemaname='public' AND relname='user_scores';
SELECT 'EPOCH_UPDATES|'||n_tup_upd FROM pg_stat_xact_user_tables WHERE schemaname='flash_study_batch_private' AND relname='score_epoch';
COMMIT;
\endif
RESET ROLE;
SELECT 'WAL_BYTES|'||pg_wal_lsn_diff(pg_current_wal_insert_lsn(),:'begin_value'::pg_lsn)::text;
SELECT flash_fixture.assert_true((SELECT count(*)=21 FROM public.study_review_events),'20 grades + one preexisting history row');
\if :legacy
SELECT flash_fixture.assert_true((SELECT count(*)=0 FROM flash_study_batch_private.grade_receipts),'legacy has no receipts');
\else
SELECT flash_fixture.assert_true((SELECT count(*)=20 FROM flash_study_batch_private.grade_receipts),'20 immutable receipts');
SELECT flash_fixture.assert_true((SELECT sum(revision)-18014398509481981=20 FROM flash_study_batch_private.score_epoch),'revision advances 20 total; unrelated near-limit fixture rows unchanged');
\endif
-- Exact score/history equivalence across modes. Original/grouped additionally
-- compare receipts/epoch/result output via the differential runner.
SELECT 'BENCH_STATE|'||jsonb_build_object(
 'scores',(SELECT jsonb_agg(to_jsonb(s) ORDER BY card_id,user_id) FROM public.user_scores s),
 'history',(SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM public.study_review_events h))::text;
