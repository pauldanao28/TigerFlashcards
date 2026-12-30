-- REVIEW / SYNTHETIC ONLY, NOT A MIGRATION OR ACTIVATION. Exact 6e95a294 base.
-- Apply only after exact preparatory + boundary drafts in marked disposable
-- loopback test database. Existing app/legacy/owner/cascade gates unchanged.
\set ON_ERROR_STOP on
begin;
do $$
begin
 if current_database()<>'flash_grouped_fixture'
  or pg_catalog.shobj_description((select oid from pg_catalog.pg_database where datname=current_database()),'pg_database') is distinct from 'FLASH_GROUPED_REVIEW_DUMMY_ONLY'
  or inet_server_addr() is distinct from '127.0.0.1'::inet
 then raise exception 'Grouped Study draft requires marked disposable loopback fixture';end if;
end $$;
create or replace function flash_study_batch_private.apply_study_grade_batch(p_events jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 u uuid:=auth.uid(); mode_row flash_study_batch_private.account_mode%rowtype;
 mem flash_study_batch_private.membership_epoch%rowtype; epoch flash_study_batch_private.score_epoch%rowtype;
 prior flash_study_batch_private.grade_receipts%rowtype; sc public.user_scores%rowtype;
 e jsonb;a jsonb;fp text;v_event_id uuid;cid uuid;did uuid;devid uuid;seqno bigint;me uuid;se uuid;
 v_outcome text;why text;v_direction text;v_passed boolean;times timestamptz;prev timestamptz;rx bigint;
 jp jsonb;en jsonb;oldstat jsonb;updated jsonb;pass_count bigint;fail_count bigint;total_count bigint;
 new_reflex bigint;new_attempts integer;new_updated timestamptz;
 receipts jsonb:='[]';scores jsonb:='[]';score_ids uuid[]:='{}';seen uuid[]:='{}';
 -- Bounded function-local composite arrays. No temp table, new persistent
 -- staging row or reordered event processing. Canonical key is actor/card.
 cache_ids uuid[]:='{}';dirty_ids uuid[]:='{}';cache_idx integer;affected bigint;
 score_baselines public.user_scores[]:='{}'; score_acc public.user_scores[]:='{}';
 epoch_baselines flash_study_batch_private.score_epoch[]:='{}'; epoch_acc flash_study_batch_private.score_epoch[]:='{}';
 base_sc public.user_scores%rowtype; written_sc public.user_scores%rowtype;
 base_epoch flash_study_batch_private.score_epoch%rowtype; written_epoch flash_study_batch_private.score_epoch%rowtype;
begin
 if u is null then raise exception 'Sign in required'; end if;
 if jsonb_typeof(p_events) is distinct from 'array' then raise exception 'Invalid grade batch';end if;
 if jsonb_array_length(p_events) not between 1 and 50 or octet_length(p_events::text)>65536 then raise exception 'Invalid grade batch size'; end if;
 -- Entire malformed batch fails before data mutation. No foreign account IDs.
 for e in select value from jsonb_array_elements(p_events) loop
  if not flash_study_batch_private.event_valid(e,u,now()) then raise exception 'Invalid grade event';end if;
  v_event_id:=(e->>'eventId')::uuid;if v_event_id=any(seen) then raise exception 'Duplicate batch UUID';end if;seen:=array_append(seen,v_event_id);
 end loop;
 select * into mode_row from flash_study_batch_private.account_mode where user_id=u for update;
 if not found or mode_row.mode<>'batch' or mode_row.legacy_drained_at is null or mode_row.boundary_verified_at is null or coalesce(length(mode_row.boundary_revision),0)=0 then raise exception 'Study batch not activated';end if;
 for e in select value from jsonb_array_elements(p_events) loop
  v_event_id:=(e->>'eventId')::uuid;cid:=(e->>'cardId')::uuid;did:=(e->>'deckId')::uuid;devid:=(e->>'deviceId')::uuid;
  seqno:=(e->>'seq')::bigint;me:=(e->>'membershipEpoch')::uuid;se:=(e->>'scoreEpoch')::uuid;
  fp:=flash_study_batch_private.fingerprint(e);a:=e->'action';times:=(e->>'reviewedAt')::timestamptz;
  why:=null;v_outcome:=null;
  -- The actual owned deck/membership row is locked against removal/transfer.
  perform 1 from public.decks d where d.id=did and d.user_id=u for update;
  if not found then why:='Deck ownership changed';end if;
  if why is null then
   perform 1 from public.deck_cards dc where dc.deck_id=did and dc.card_id=cid for update;
   if not found then why:='Card membership changed';end if;
  end if;
  if why is null then
   select * into mem from flash_study_batch_private.membership_epoch where user_id=u and deck_id=did and card_id=cid for update;
   if not found or mem.mode_epoch<>mode_row.mode_epoch or mem.membership_epoch<>me then why:='Membership epoch changed';end if;
  end if;
  if why is null then
   -- Match the verified old queued-review RPC's per-card lock. Future legacy
   -- mode boundary must lock mode before this lock to avoid activation races.
   perform pg_advisory_xact_lock(hashtextextended(u::text||':'||cid::text,0));
   select * into epoch from flash_study_batch_private.score_epoch where user_id=u and card_id=cid for update;
   if not found or epoch.mode_epoch<>mode_row.mode_epoch or epoch.score_epoch<>se then why:='Score epoch changed';end if;
  end if;
  if why is null then
   -- Do not fabricate a missing baseline after a delete/reset. Activation or
   -- a separately approved guarded initialization must establish row+epoch.
   select * into sc from public.user_scores where user_id=u and card_id=cid for update;
   if not found then why:='Canonical score missing';end if;
  end if;
  if why is null then
   -- Both exact underlying rows are already locked. Repeated cards can use
   -- in-memory accumulated values while retaining per-event deck checks.
   cache_idx:=array_position(cache_ids,cid);
   if cache_idx is null then
    cache_ids:=array_append(cache_ids,cid);cache_idx:=cardinality(cache_ids);
    score_baselines:=array_append(score_baselines,sc);score_acc:=array_append(score_acc,sc);
    epoch_baselines:=array_append(epoch_baselines,epoch);epoch_acc:=array_append(epoch_acc,epoch);
   else
    -- No unclassified trigger or side writer may silently alter the canonical
    -- rows behind the accumulator. Actual observer inventory remains a gate.
    if sc is distinct from score_baselines[cache_idx] or epoch is distinct from epoch_baselines[cache_idx]
    then raise exception 'Canonical Study row changed during grouped batch';end if;
    sc:=score_acc[cache_idx];epoch:=epoch_acc[cache_idx];
   end if;
  end if;
  if why is null then
   select * into prior from flash_study_batch_private.grade_receipts where user_id=u and event_id=v_event_id;
   if found then
    if prior.payload is distinct from e or prior.fingerprint<>fp then why:='Same UUID has a different payload';
    elsif prior.mode_epoch<>mode_row.mode_epoch or prior.membership_epoch<>me or prior.score_epoch<>se then why:='Generation changed since receipt';
    else v_outcome:='duplicate';end if;
   elsif exists(select 1 from flash_study_batch_private.grade_receipts where user_id=u and device_id=devid and seq=seqno) then why:='Device sequence already used';
   elsif exists(select 1 from public.study_review_events where user_id=u and client_event_id=v_event_id) then why:='Legacy review UUID without grade receipt; reconcile explicitly';end if;
  end if;
  if why is null then
   jp:=sc.scores_json->'jp_to_en';en:=sc.scores_json->'en_to_jp';
   if not flash_study_batch_private.stats_valid(jp) or not flash_study_batch_private.stats_valid(en)
     or sc.reflex_time_total_ms not between 0 and 9007199254740991 or sc.reflex_attempts<0 then why:='Canonical score requires reconciliation';end if;
  end if;
  if why is null and v_outcome is null then
   if a->>'kind'='known_seed' and ((jp->>'total')::bigint>0 or (en->>'total')::bigint>0) then v_outcome:='already-reviewed';
   else
    if epoch.revision>=9007199254740991 then raise exception 'Grade revision exhausted';end if;
    new_reflex:=sc.reflex_time_total_ms;new_attempts:=sc.reflex_attempts;new_updated:=greatest(sc.updated_at,times);
    if a->>'kind'='known_seed' then
     updated:=jsonb_set(jsonb_set(sc.scores_json,'{jp_to_en}',jp||jsonb_build_object('pass',5,'fail',0,'total',5,'percent',100)),'{en_to_jp}',en||jsonb_build_object('pass',5,'fail',0,'total',5,'percent',100));
    else
     v_direction:=a->>'direction';v_passed:=(a->>'passed')::boolean;oldstat:=sc.scores_json->v_direction;
     pass_count:=(oldstat->>'pass')::bigint+case when v_passed then 1 else 0 end;
     fail_count:=(oldstat->>'fail')::bigint+case when v_passed then 0 else 1 end;
     total_count:=(oldstat->>'total')::bigint+1;
     if total_count>9007199254740991 then raise exception 'Grade counters exhausted';end if;
     updated:=jsonb_set(sc.scores_json,array[v_direction],oldstat||jsonb_build_object('pass',pass_count,'fail',fail_count,'total',total_count,'percent',round(pass_count::numeric*100/total_count)));
     if a ? 'reflexMs' then
      rx:=(a->>'reflexMs')::bigint;
      if rx>9007199254740991-new_reflex or new_attempts>=2147483647 then raise exception 'Reflex counters exhausted';end if;
      new_reflex:=new_reflex+rx;new_attempts:=new_attempts+1;
     end if;
     -- Only actual Study grades produce review history; same verified earlier
     -- timestamp rule, no retrospective neighbor rewrite, no streak award here.
     select max(reviewed_at) into prev from public.study_review_events where user_id=u and card_id=cid and reviewed_at<times;
     insert into public.study_review_events(user_id,card_id,direction,passed,reviewed_at,previous_reviewed_at,client_event_id)
       values(u,cid,v_direction,v_passed,times,prev,v_event_id);
    end if;
    -- Preserve priority/prioritized_at, last_reviewed_at and unrelated fields.
    -- Revision/overflow are checked on each accepted event exactly as before.
    sc.scores_json:=updated;sc.reflex_time_total_ms:=new_reflex;sc.reflex_attempts:=new_attempts;sc.updated_at:=new_updated;
    epoch.revision:=epoch.revision+1;
    score_acc[cache_idx]:=sc;epoch_acc[cache_idx]:=epoch;
    if not(cid=any(dirty_ids)) then dirty_ids:=array_append(dirty_ids,cid);end if;
    v_outcome:='accepted';
   end if;
   insert into flash_study_batch_private.grade_receipts(user_id,event_id,device_id,seq,deck_id,card_id,mode_epoch,membership_epoch,score_epoch,payload,fingerprint,outcome)
    values(u,v_event_id,devid,seqno,did,cid,mode_row.mode_epoch,me,se,e,fp,v_outcome);
  end if;
  if why is not null then
   receipts:=receipts||jsonb_build_array(jsonb_build_object('eventId',v_event_id::text,'cardId',cid::text,'fingerprint',fp,'outcome','conflict','reason',why));
  else
   receipts:=receipts||jsonb_build_array(jsonb_build_object('eventId',v_event_id::text,'cardId',cid::text,'fingerprint',fp,'outcome',v_outcome));
   if not(cid=any(score_ids)) then score_ids:=array_append(score_ids,cid);end if;
  end if;
 end loop;
 -- Flush only dirty cards once each, deterministic existing card order.
 -- All affected account/deck/membership/card/epoch/score locks were taken in
 -- original event order under the same existing boundary wrapper/permit.
 -- A missing/changed row, trigger mutation, zero/multiple rows or exception
 -- rolls back every per-event history and receipt inserted in this transaction.
 for cid in select x from unnest(dirty_ids) as d(x) order by x loop
  cache_idx:=array_position(cache_ids,cid);
  sc:=score_acc[cache_idx];epoch:=epoch_acc[cache_idx];
  base_sc:=score_baselines[cache_idx];base_epoch:=epoch_baselines[cache_idx];
  update public.user_scores us set scores_json=sc.scores_json,reflex_time_total_ms=sc.reflex_time_total_ms,
    reflex_attempts=sc.reflex_attempts,updated_at=sc.updated_at
   where us.user_id=u and us.card_id=cid and us is not distinct from base_sc
   returning us.* into written_sc;
  get diagnostics affected=row_count;
  if affected<>1 or written_sc is distinct from sc then raise exception 'Canonical Study score flush failed';end if;
  update flash_study_batch_private.score_epoch ep set revision=epoch.revision
   where ep.user_id=u and ep.card_id=cid and ep.mode_epoch=mode_row.mode_epoch
     and ep.score_epoch=epoch.score_epoch and ep.revision=base_epoch.revision
   returning ep.* into written_epoch;
  get diagnostics affected=row_count;
  if affected<>1 or written_epoch is distinct from epoch then raise exception 'Canonical Study epoch flush failed';end if;
 end loop;
 -- Final canonical revisions after the entire transaction, not per-event
 -- intermediate state. Clients compare exact epoch/revision before settling.
 foreach cid in array score_ids loop
  select * into sc from public.user_scores where user_id=u and card_id=cid;
  select * into epoch from flash_study_batch_private.score_epoch where user_id=u and card_id=cid;
  scores:=scores||jsonb_build_array(jsonb_build_object('account',u::text,'cardId',cid::text,'scoreEpoch',epoch.score_epoch::text,
    'revision',epoch.revision,'scores',sc.scores_json,'reflexTotalMs',sc.reflex_time_total_ms,'reflexAttempts',sc.reflex_attempts,
    'updatedAt',case when sc.updated_at is null then null else to_char(sc.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end));
 end loop;
 return jsonb_build_object('receipts',receipts,'scores',scores);
end $$;
revoke all on function flash_study_batch_private.apply_study_grade_batch(jsonb) from public,anon,authenticated,service_role;
commit;
