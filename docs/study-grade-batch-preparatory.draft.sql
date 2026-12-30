-- REVIEW DRAFT ONLY. New private mode/epochs/receipts and one new RPC.
-- No activation procedure, seed, existing grant/trigger/function change or data migration.
-- Never apply directly; exact existing-write boundary and owner approval remain mandatory.
begin;
create schema flash_study_batch_private;
revoke all on schema flash_study_batch_private from public,anon,authenticated,service_role;
create table flash_study_batch_private.account_mode(
 user_id uuid primary key references auth.users(id) on delete cascade,
 mode text not null default 'legacy' check(mode in ('legacy','batch')),
 mode_epoch uuid not null,
 legacy_drained_at timestamptz,
 boundary_verified_at timestamptz,
 boundary_revision text,
 check(mode='legacy' or (legacy_drained_at is not null and boundary_verified_at is not null and coalesce(length(boundary_revision),0)>0))
);
create table flash_study_batch_private.membership_epoch(
 user_id uuid not null references flash_study_batch_private.account_mode(user_id) on delete cascade,
 deck_id uuid not null,card_id uuid not null,mode_epoch uuid not null,membership_epoch uuid not null,
 primary key(user_id,deck_id,card_id)
);
create table flash_study_batch_private.score_epoch(
 user_id uuid not null references flash_study_batch_private.account_mode(user_id) on delete cascade,
 card_id uuid not null,mode_epoch uuid not null,score_epoch uuid not null,
 revision bigint not null default 0 check(revision between 0 and 9007199254740991),
 primary key(user_id,card_id)
);
create table flash_study_batch_private.grade_receipts(
 user_id uuid not null references auth.users(id) on delete cascade,event_id uuid not null,
 device_id uuid not null,seq bigint not null check(seq between 1 and 9007199254740991),
 deck_id uuid not null,card_id uuid not null,mode_epoch uuid not null,membership_epoch uuid not null,score_epoch uuid not null,
 payload jsonb not null,fingerprint text not null,outcome text not null check(outcome in ('accepted','already-reviewed')),
 applied_at timestamptz not null default now(),
 primary key(user_id,event_id),unique(user_id,device_id,seq)
);
alter table flash_study_batch_private.account_mode enable row level security;
alter table flash_study_batch_private.membership_epoch enable row level security;
alter table flash_study_batch_private.score_epoch enable row level security;
alter table flash_study_batch_private.grade_receipts enable row level security;
revoke all on all tables in schema flash_study_batch_private from public,anon,authenticated,service_role;

-- Validate actual cumulative score fields without normalizing historical totals.
create function flash_study_batch_private.stats_valid(s jsonb) returns boolean
language plpgsql immutable security invoker set search_path=pg_catalog,pg_temp as $$
declare k text; n numeric;
begin
 if jsonb_typeof(s) is distinct from 'object' then return false; end if;
 foreach k in array array['pass','fail','total','percent'] loop
  if jsonb_typeof(s->k) is distinct from 'number' then return false; end if;
  n:=(s->>k)::numeric;
  if n<0 or n<>trunc(n) or n>9007199254740991 then return false; end if;
 end loop;
 return (s->>'pass')::numeric<=(s->>'total')::numeric
   and (s->>'fail')::numeric<=(s->>'total')::numeric and (s->>'percent')::numeric<=100;
exception when others then return false;
end $$;
create function flash_study_batch_private.event_valid(e jsonb,u uuid,at_time timestamptz) returns boolean
language plpgsql immutable security invoker set search_path=pg_catalog,pg_temp as $$
declare k text; a jsonb; n numeric; t timestamptz;
begin
 if jsonb_typeof(e) is distinct from 'object' or (select count(*) from jsonb_object_keys(e))<>10
  or not(e ?& array['account','eventId','deviceId','seq','deckId','cardId','membershipEpoch','scoreEpoch','reviewedAt','action']) then return false; end if;
 foreach k in array array['account','eventId','deviceId','deckId','cardId','membershipEpoch','scoreEpoch'] loop
  if jsonb_typeof(e->k) is distinct from 'string' or (e->>k) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
 end loop;
 if (e->>'account')::uuid is distinct from u then return false; end if;
 if jsonb_typeof(e->'seq') is distinct from 'number' then return false; end if;
 n:=(e->>'seq')::numeric;
 if n<1 or n>9007199254740991 or trunc(n)<>n then return false; end if;
 if jsonb_typeof(e->'reviewedAt') is distinct from 'string' or (e->>'reviewedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$' then return false; end if;
 t:=(e->>'reviewedAt')::timestamptz;
 if t>at_time+interval '5 minutes' then return false; end if;
 a:=e->'action';
 if jsonb_typeof(a) is distinct from 'object' then return false; end if;
 if a->>'kind'='known_seed' then return (select count(*) from jsonb_object_keys(a))=1; end if;
 if a->>'kind' is distinct from 'grade' or not(a ?& array['kind','direction','passed'])
   or (select count(*) from jsonb_object_keys(a))<>(case when a ? 'reflexMs' then 4 else 3 end)
   or jsonb_typeof(a->'direction') is distinct from 'string' or a->>'direction' not in ('jp_to_en','en_to_jp') or jsonb_typeof(a->'passed') is distinct from 'boolean' then return false; end if;
 if a ? 'reflexMs' then
  if jsonb_typeof(a->'reflexMs') is distinct from 'number' or (a->>'passed')::boolean is not true then return false; end if;
  n:=(a->>'reflexMs')::numeric;
  if n<0 or n>9007199254740991 or trunc(n)<>n then return false; end if;
 end if;
 return true;
exception when others then return false;
end $$;

-- Format exactly the compact, ASCII client payload identity, not a client
-- supplied hash. Keep the whole canonical JSONB as authoritative receipt.
create function flash_study_batch_private.fingerprint(e jsonb) returns text
language sql immutable security invoker set search_path=pg_catalog,pg_temp as $$
 select '['||string_agg(v::text,',' order by ord)||']'
 from jsonb_array_elements(
  jsonb_build_array(e->>'account',e->>'eventId',e->>'deviceId',(e->>'seq')::bigint,e->>'deckId',e->>'cardId',e->>'membershipEpoch',e->>'scoreEpoch',e->>'reviewedAt',e->'action'->>'kind')
  || case when e->'action'->>'kind'='grade' then jsonb_build_array(e->'action'->>'direction',(e->'action'->>'passed')::boolean,(e->'action'->>'reflexMs')::bigint) else '[]'::jsonb end
 ) with ordinality as x(v,ord)
$$;
revoke all on function flash_study_batch_private.stats_valid(jsonb),flash_study_batch_private.event_valid(jsonb,uuid,timestamptz),flash_study_batch_private.fingerprint(jsonb) from public,anon,authenticated,service_role;

-- Additive preparatory function. No actual account can opt in from this draft.
-- Later approved activation/legacy-boundary code must share account-mode lock
-- first, then exact deck/card membership and epoch/canonical row locks.
create function public.apply_study_grade_batch(p_events jsonb) returns jsonb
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
    update public.user_scores set scores_json=updated,reflex_time_total_ms=new_reflex,reflex_attempts=new_attempts,updated_at=new_updated where user_id=u and card_id=cid;
    update flash_study_batch_private.score_epoch set revision=revision+1 where user_id=u and card_id=cid;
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
revoke all on function public.apply_study_grade_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.apply_study_grade_batch(jsonb) to authenticated;
commit;
