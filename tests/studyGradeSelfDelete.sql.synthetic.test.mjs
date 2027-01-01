// Review-only synthetic fixture. PGlite is one connection; this does not prove real concurrency or live privileges.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const sql=readFileSync(new URL('../docs/study-grade-batch-preparatory.draft.sql',import.meta.url),'utf8');
const boundary=readFileSync(new URL('../docs/study-grade-batch-boundary.draft.sql',import.meta.url),'utf8');
const erasure=readFileSync(new URL('../docs/study-grade-self-delete-bridge.draft.sql',import.meta.url),'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const A=id(1),B=id(2),deck=id(3),otherDeck=id(4),card=id(5),otherCard=id(6),modeEpoch=id(7),me=id(8),se=id(9),device=id(10),sessionA=id(11),sessionB=id(12),expiredA=id(13);
const zero={pass:0,fail:0,total:0,percent:0};
const baseline={jp_to_en:{pass:8,fail:2,total:10,percent:80,tag:'preserve'},en_to_jp:zero,custom:'keep'};
const grade={account:A,eventId:id(50),deviceId:device,seq:1,deckId:deck,cardId:card,membershipEpoch:me,scoreEpoch:se,reviewedAt:new Date(Date.now()-600000).toISOString(),action:{kind:'grade',direction:'jp_to_en',passed:true,reflexMs:20}};
async function create(mode){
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

 if(mode!=='non-pilot')await db.query("insert into flash_study_batch_private.account_mode(user_id,mode,mode_epoch) values($1,'legacy',$2)",[A,modeEpoch]);
 await db.exec(boundary);
 await db.exec(erasure);
 const root=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','{}',false)");};
 const as=async (u,sid,role='authenticated')=>{await root();await db.exec('set role '+role);await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[u,JSON.stringify(sid?{session_id:sid}:{})]);};
 const count=async(q,args=[])=>Number((await db.query(q,args)).rows[0].n);
 const users=()=>count('select count(*) n from auth.users');
 const permits=()=>count('select count(*) n from flash_study_batch_private.delete_permit');
 const manifest=()=>count('select count(*) n from flash_study_batch_private.delete_manifest');
 const erase=()=>db.query('select public.delete_user_forever()');
 if(mode!=='non-pilot'&&mode!=='legacy')await db.query("update flash_study_batch_private.account_mode set mode=$2,legacy_drained_at=now(),boundary_verified_at=now(),boundary_revision='fixture' where user_id=$1",[A,mode]);
 if(mode==='batch'){
  await db.query('insert into flash_study_batch_private.membership_epoch values($1,$2,$3,$4,$5)',[A,deck,card,modeEpoch,me]);
  await db.query('insert into flash_study_batch_private.score_epoch(user_id,card_id,mode_epoch,score_epoch) values($1,$2,$3,$4)',[A,card,modeEpoch,se]);
  await as(A,sessionA);let r=(await db.query('select public.apply_study_grade_batch($1::jsonb) value',[JSON.stringify([grade])])).rows[0].value;if(typeof r==='string')r=JSON.parse(r);assert.equal(r.receipts[0].outcome,'accepted');await root();
 }
 return {db,root,as,count,users,permits,manifest,erase};
 }catch(error){await db.close();throw error;}
}
for(const mode of ['non-pilot','legacy','frozen','batch','paused'])test('exact synthetic self-delete in '+mode+' preserves other owner and shared cards',async()=>{
 const f=await create(mode);const {db,as,root,count,users,permits,manifest,erase}=f;
 try{
  await as(A,sessionA);
  await assert.rejects(db.query('insert into flash_study_batch_private.delete_permit values(txid_current(),$1)',[A]),/permission denied/i);
  await db.exec('begin');
  await erase();
  await assert.rejects(db.query('select public.record_study_review($1,$2,true)',[card,'jp_to_en']),/no longer active/i);
  await db.exec('rollback');
  await root();assert.equal(await users(),2);assert.equal(await permits(),0);assert.equal(await manifest(),0);
  await as(A,sessionA);await erase();await root();
  assert.equal(await users(),1);
  for(const rel of ['decks','user_scores','study_review_events'])assert.equal(await count('select count(*) n from '+rel+' where user_id=$1',[A]),0);
  assert.equal(await count('select count(*) n from deck_cards where deck_id=$1',[deck]),0);
  assert.equal(await count('select count(*) n from deck_cards where deck_id=$1',[otherDeck]),2);
  assert.equal(await count('select count(*) n from user_scores where user_id=$1',[B]),2);
  assert.equal(await count('select count(*) n from study_review_events where user_id=$1',[B]),1);
  assert.equal(await count('select count(*) n from master_cards'),2);
  assert.equal(await count('select count(*) n from master_cards where id=$1 and creator_id is null',[card]),1);
  for(const rel of ['account_mode','membership_epoch','score_epoch','grade_receipts'])assert.equal(await count('select count(*) n from flash_study_batch_private.'+rel+' where user_id=$1',[A]),0);
  assert.equal(await permits(),0);assert.equal(await manifest(),0);
  await as(A,sessionA);await assert.rejects(erase(),/no longer active/i);
  await assert.rejects(db.query('select public.record_study_review($1,$2,true)',[card,'jp_to_en']),/no longer active/i);
 }finally{await db.close()}
});
test('missing/foreign/expired/malformed session, unclassified direct erasure and shared-card deletion are refused',async()=>{
 const {db,as,root,users,permits,manifest,erase}=await create('batch');
 try{
  for(const sid of [null,sessionB,expiredA,'invalid']){await as(A,sid);await assert.rejects(erase(),/Active account session required/i);}
  await as('',null,'anon');await assert.rejects(erase(),/permission denied/i);
  await root();
  await assert.rejects(db.query('delete from auth.users where id=$1',[A]),/Unclassified/i);
  await assert.rejects(db.query('delete from master_cards where id=$1',[card]),/Unclassified/i);
  assert.equal(await users(),2);assert.equal(await permits(),0);assert.equal(await manifest(),0);
 }finally{await db.close()}
});
test('unexpected cross-owner cascade rolls back complete erasure and removes permit',async()=>{
 const {db,as,root,count,users,permits,manifest,erase}=await create('batch');
 try{
  await db.exec("create function public.fixture_bad_cascade() returns trigger language plpgsql as $$begin delete from public.user_scores where user_id <> old.id;return old;end;$$; create trigger zz_fixture_bad_cascade after delete on auth.users for each row execute function public.fixture_bad_cascade()");
  await as(A,sessionA);await assert.rejects(erase(),/Cross-account Study delete denied/i);await root();
  assert.equal(await users(),2);assert.equal(await count('select count(*) n from user_scores where user_id=$1',[A]),1);assert.equal(await count('select count(*) n from user_scores where user_id=$1',[B]),2);
  assert.equal(await permits(),0);assert.equal(await manifest(),0);
 }finally{await db.close()}
});
