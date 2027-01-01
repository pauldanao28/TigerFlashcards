// Review-only synthetic fixture. PGlite is one connection; this does not prove real concurrency or live privileges.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const sql=readFileSync(new URL('../docs/study-grade-batch-preparatory.draft.sql',import.meta.url),'utf8');
const boundary=readFileSync(new URL('../docs/study-grade-batch-boundary.draft.sql',import.meta.url),'utf8');
const erasure=readFileSync(new URL('../docs/study-grade-self-delete-bridge.draft.sql',import.meta.url),'utf8');
const legacyRecorder="CREATE OR REPLACE FUNCTION public.record_study_review_queued(\n  p_card_id uuid, p_direction text, p_passed boolean,\n  p_event_id uuid, p_reviewed_at timestamptz\n) RETURNS void LANGUAGE plpgsql SECURITY DEFINER\nSET search_path = public, pg_temp AS $$\nDECLARE\n  v_user uuid := auth.uid();\n  v_previous timestamptz;\n  v_time timestamptz := p_reviewed_at;\nBEGIN\n  IF v_user IS NULL THEN RAISE EXCEPTION 'Sign in required'; END IF;\n  IF p_event_id IS NULL THEN RAISE EXCEPTION 'Event id required'; END IF;\n  IF p_direction NOT IN ('jp_to_en','en_to_jp') THEN RAISE EXCEPTION 'Invalid direction'; END IF;\n  -- Do not drop genuine old offline grades after a long disconnected period.\n  IF v_time IS NULL OR v_time > now() + interval '5 minutes'\n  THEN RAISE EXCEPTION 'Invalid or future review timestamp'; END IF;\n\n  -- Serialize attempts on the same word and deduplicate retries across devices.\n  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_card_id::text, 0));\n  IF EXISTS (\n    SELECT 1 FROM public.study_review_events\n    WHERE user_id = v_user AND client_event_id = p_event_id\n  ) THEN RETURN; END IF;\n\n  SELECT max(reviewed_at) INTO v_previous\n  FROM public.study_review_events\n  WHERE user_id = v_user AND card_id = p_card_id\n    AND reviewed_at < v_time;\n\n  INSERT INTO public.study_review_events\n    (user_id, card_id, direction, passed, reviewed_at, previous_reviewed_at, client_event_id)\n  VALUES\n    (v_user, p_card_id, p_direction, p_passed, v_time, v_previous, p_event_id)\n  ON CONFLICT DO NOTHING;\nEND;\n$$;\n\n";
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const A=id(1),B=id(2),deck=id(3),otherDeck=id(4),card=id(5),otherCard=id(6),modeEpoch=id(7),me=id(8),se=id(9),device=id(10),sessionA=id(11),sessionB=id(12),expiredA=id(13);
const zero={pass:0,fail:0,total:0,percent:0};
const baseline={jp_to_en:{pass:8,fail:2,total:10,percent:80,tag:'preserve'},en_to_jp:zero,custom:'keep'};
const grade={account:A,eventId:id(50),deviceId:device,seq:1,deckId:deck,cardId:card,membershipEpoch:me,scoreEpoch:se,reviewedAt:new Date(Date.now()-600000).toISOString(),action:{kind:'grade',direction:'jp_to_en',passed:true,reflexMs:20}};
async function create(mode,benchmarkCards=1){
 const db=new PGlite();
 try{
 await db.exec(`
 create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,not_after timestamptz);
 create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)$$;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
 create table public.master_cards(id uuid primary key,creator_id uuid references auth.users(id) on delete set null);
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
 `);

 await db.exec(sql);
 await db.query('insert into auth.users values($1),($2)',[A,B]);
 await db.query('insert into public.master_cards(id,creator_id) values($1,$2),($3,$4)',[card,A,otherCard,B]);
 await db.query("insert into public.decks(id,user_id,title) values($1,$2,'Own'),($3,$4,'Other')",[deck,A,otherDeck,B]);
 await db.query('insert into public.deck_cards(deck_id,card_id) values($1,$2),($3,$4),($3,$2)',[deck,card,otherDeck,otherCard]);
 await db.query('insert into public.user_scores(user_id,card_id,scores_json,is_priority,reflex_time_total_ms,reflex_attempts) values($1,$2,$3::jsonb,true,100,2),($4,$5,$6::jsonb,false,0,0)',[A,card,JSON.stringify(baseline),B,otherCard,JSON.stringify({jp_to_en:zero,en_to_jp:zero})]);
 await db.query('insert into public.user_scores(user_id,card_id,scores_json) values($1,$2,$3::jsonb)',[B,card,JSON.stringify({jp_to_en:zero,en_to_jp:zero})]);
 await db.query("insert into auth.sessions(id,user_id,not_after) values($1,$2,null),($3,$4,null),($5,$2,now()-interval '1 hour')",[sessionA,A,sessionB,B,expiredA]);
 await db.query("insert into public.study_review_events(user_id,card_id,direction,passed) values($1,$2,'jp_to_en',true),($3,$2,'jp_to_en',false)",[A,card,B]);
 await db.exec("create function public.delete_user_forever() returns void language plpgsql security definer set search_path=public as $$begin delete from auth.users where id=auth.uid();end;$$; grant execute on function public.delete_user_forever() to anon,authenticated,service_role");

 const cards=[card];
 for(let i=1;i<benchmarkCards;i++){const c=id(100+i);cards.push(c);await db.query('insert into public.master_cards(id,creator_id) values($1,$2)',[c,A]);await db.query('insert into public.deck_cards(deck_id,card_id) values($1,$2)',[deck,c]);await db.query('insert into public.user_scores(user_id,card_id,scores_json,is_priority,reflex_time_total_ms,reflex_attempts) values($1,$2,$3::jsonb,true,100,2)',[A,c,JSON.stringify(baseline)]);}
 await db.query("update public.user_scores set updated_at=$2,last_reviewed_at=$2 where user_id=$1",[A,new Date(startTime-86400000).toISOString()]);
 if(mode!=='non-pilot'&&mode!=='legacy-bench')await db.query("insert into flash_study_batch_private.account_mode(user_id,mode,mode_epoch) values($1,'legacy',$2)",[A,modeEpoch]);
 if(mode==='legacy-bench'){await db.exec(legacyRecorder);}else{await db.exec(boundary);await db.exec(erasure);}
 const root=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','{}',false)");};
 const as=async (u,sid,role='authenticated')=>{await root();await db.exec('set role '+role);await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[u,JSON.stringify(sid?{session_id:sid}:{})]);};
 const count=async(q,args=[])=>Number((await db.query(q,args)).rows[0].n);
 const users=()=>count('select count(*) n from auth.users');
 const permits=()=>count('select count(*) n from flash_study_batch_private.delete_permit');
 const manifest=()=>count('select count(*) n from flash_study_batch_private.delete_manifest');
 const erase=()=>db.query('select public.delete_user_forever()');
 if(mode!=='non-pilot'&&mode!=='legacy'&&mode!=='legacy-bench')await db.query("update flash_study_batch_private.account_mode set mode=$2,legacy_drained_at=now(),boundary_verified_at=now(),boundary_revision='fixture' where user_id=$1",[A,mode]);
 if(mode==='batch'){
  for(const c of cards){await db.query('insert into flash_study_batch_private.membership_epoch values($1,$2,$3,$4,$5)',[A,deck,c,modeEpoch,me]);await db.query('insert into flash_study_batch_private.score_epoch(user_id,card_id,mode_epoch,score_epoch) values($1,$2,$3,$4)',[A,c,modeEpoch,se]);}
 }
 return {db,root,as,count,users,permits,manifest,erase,cards};
 }catch(error){await db.close();throw error;}
}

const startTime=Date.now()-600_000;
async function measure(mode,cardN) {
 const f=await create(mode,cardN),{db,as,root,cards}=f;
 try{
  await as(A,sessionA);
  const events=Array.from({length:20},(_,i)=>({account:A,eventId:id(200+i),deviceId:device,seq:i+1,deckId:deck,cardId:cards[i%cards.length],membershipEpoch:me,scoreEpoch:se,reviewedAt:new Date(startTime+i*1000).toISOString(),action:{kind:'grade',direction:'jp_to_en',passed:i%4!==0}}));
  const begin=(await db.query('select pg_current_wal_insert_lsn()::text wal')).rows[0].wal;
  const started=performance.now(), totals=new Map();
  let calls=0;
  if(mode==='legacy-bench'){
   for(const event of events){
    const n=totals.get(event.cardId)??{pass:8,fail:2};if(event.action.passed)n.pass++;else n.fail++;totals.set(event.cardId,n);
    const score={...baseline,jp_to_en:{...baseline.jp_to_en,pass:n.pass,fail:n.fail,total:n.pass+n.fail,percent:Math.round(n.pass*100/(n.pass+n.fail))}};
    await db.query('update public.user_scores set scores_json=$3::jsonb,updated_at=$4 where user_id=$1 and card_id=$2',[A,event.cardId,JSON.stringify(score),event.reviewedAt]);calls++;
    await db.query("select public.record_study_review_queued($1,'jp_to_en',$2,$3,$4)",[event.cardId,event.action.passed,event.eventId,event.reviewedAt]);calls++;
   }
  } else{
   for(let i=0;i<events.length;i+=5){const r=(await db.query('select public.apply_study_grade_batch($1::jsonb) value',[JSON.stringify(events.slice(i,i+5))])).rows[0].value;assert.equal((typeof r==='string'?JSON.parse(r):r).receipts.length,5);calls++;}
  }
  const elapsedMs=performance.now()-started;
  const walBytes=Number((await db.query('select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),$1::pg_lsn) bytes',[begin])).rows[0].bytes);
  await root();
  const scores=(await db.query('select card_id,scores_json,reflex_time_total_ms,reflex_attempts,is_priority,updated_at,last_reviewed_at from public.user_scores where user_id=$1 order by card_id',[A])).rows;
  const history=(await db.query('select card_id,direction,passed,reviewed_at,previous_reviewed_at,client_event_id from public.study_review_events where user_id=$1 and client_event_id is not null order by client_event_id',[A])).rows;
  return {mode,cardN,calls,walBytes,elapsedMs:Math.round(elapsedMs),scores,history};
 }finally{await db.close();}
}
for(const n of [1,10]){const a=await measure('legacy-bench',n),b=await measure('batch',n);assert.deepEqual(a.scores,b.scores);assert.deepEqual(a.history,b.history);console.log(JSON.stringify({cards:n,grades:20,legacyCalls:a.calls,batchCalls:b.calls,legacyWalBytes:a.walBytes,batchWalBytes:b.walBytes,legacyMs:a.elapsedMs,batchMs:b.elapsedMs,history:a.history.length,matchedScoresAndHistory:true}));}
