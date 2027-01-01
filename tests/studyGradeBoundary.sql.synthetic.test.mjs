// Isolated synthetic PostgreSQL-compatible boundary test; no production access.
// PGlite single connection cannot prove actual concurrent locks, live privileges,
// cascades, old-client behavior or owner approval. No activation API is shipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const sql=readFileSync(new URL('../docs/study-grade-batch-preparatory.draft.sql',import.meta.url),'utf8');
const boundary=readFileSync(new URL('../docs/study-grade-batch-boundary.draft.sql',import.meta.url),'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const A=id(1),B=id(2),deck=id(3),otherDeck=id(4),card=id(5),otherCard=id(6),modeEpoch=id(7),me=id(8),se=id(9),device=id(10);
const zero={pass:0,fail:0,total:0,percent:0};
const baseline={jp_to_en:{pass:8,fail:2,total:10,percent:80,tag:'preserve'},en_to_jp:zero,custom:'keep'};
const reviewedAt=new Date(Date.now()-600000).toISOString();
const grade={account:A,eventId:id(50),deviceId:device,seq:1,deckId:deck,cardId:card,membershipEpoch:me,scoreEpoch:se,reviewedAt,action:{kind:'grade',direction:'jp_to_en',passed:true,reflexMs:20}};
test('Exact boundary draft keeps legacy mode writes, refuses held old paths and preserves counts/receipts through batch replay and pause',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`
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
 `);

 await db.exec(sql);
 await db.query('insert into auth.users values($1),($2)',[A,B]);
 await db.query('insert into public.master_cards values($1),($2)',[card,otherCard]);
 await db.query("insert into public.decks(id,user_id,title) values($1,$2,'Own'),($3,$4,'Other')",[deck,A,otherDeck,B]);
 await db.query('insert into public.deck_cards(deck_id,card_id) values($1,$2),($3,$4)',[deck,card,otherDeck,otherCard]);
 await db.query('insert into public.user_scores(user_id,card_id,scores_json,is_priority,reflex_time_total_ms,reflex_attempts) values($1,$2,$3::jsonb,true,100,2),($4,$5,$6::jsonb,false,0,0)',[A,card,JSON.stringify(baseline),B,otherCard,JSON.stringify({jp_to_en:zero,en_to_jp:zero})]);
 // Fixture-only pilot preparation; production must not seed/activate from this file.
 await db.query("insert into flash_study_batch_private.account_mode(user_id,mode,mode_epoch) values($1,'legacy',$2)",[A,modeEpoch]);
 await db.exec(boundary);
 // Model exact privileges of old Git RPC migrations; overlay deliberately does not change them.
 await db.exec('revoke all on function public.record_study_review(uuid,text,boolean),public.record_study_review_queued(uuid,text,boolean,uuid,timestamptz) from public,anon; grant execute on function public.record_study_review(uuid,text,boolean),public.record_study_review_queued(uuid,text,boolean,uuid,timestamptz) to authenticated');
 const as=async u=>{await db.exec('reset role;set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[u]);};
 const root=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false)");};
 const apply=async events=>{const r=(await db.query('select public.apply_study_grade_batch($1::jsonb) as value',[JSON.stringify(events)])).rows[0].value;return typeof r==='string'?JSON.parse(r):r;};
 const direct=()=>db.query('select public.record_study_review($1,$2,true)',[card,'jp_to_en']);
 const queued=()=>db.query('select public.record_study_review_queued($1,$2,true,$3,$4)',[card,'jp_to_en',id(40),reviewedAt]);
 const score=()=>db.query("update public.user_scores set updated_at=now() where user_id=$1 and card_id=$2",[A,card]);
 const oldUpsert=()=>db.query("insert into public.user_scores(user_id,card_id,scores_json) values($1,$2,$3::jsonb) on conflict(user_id,card_id) do update set scores_json=excluded.scores_json",[A,card,JSON.stringify({jp_to_en:zero,en_to_jp:zero})]);
 const counts=async()=>Number((await db.query('select count(*) as n from public.study_review_events where user_id=$1',[A])).rows[0].n);
 await as(A);await score();await direct();await queued();await queued();assert.equal(await counts(),2);await assert.rejects(apply([grade]),/not activated/);
 await root();const rev=Number((await db.query('select legacy_revision from flash_study_batch_private.account_mode where user_id=$1',[A])).rows[0].legacy_revision);assert(rev>=3);
 await as(B);await db.query('update public.user_scores set updated_at=now() where user_id=$1 and card_id=$2',[B,otherCard]);await root();assert.equal(Number((await db.query('select count(*) as n from flash_study_batch_private.account_mode where user_id=$1',[B])).rows[0].n),0);
 // Synthetic freeze/activation is private owner fixture only, not a real API.
 await db.query("update flash_study_batch_private.account_mode set mode='frozen',legacy_drained_at=now(),boundary_verified_at=now(),boundary_revision='fixture' where user_id=$1",[A]);
 await as(A);for(const fn of [score,oldUpsert,direct,queued,()=>db.query('delete from public.deck_cards where deck_id=$1 and card_id=$2',[deck,card])])await assert.rejects(fn(),/held/);
 assert.equal(await counts(),2);await assert.rejects(apply([grade]),/not activated/);
 await root();await assert.rejects(db.query('delete from public.user_scores where user_id=$1',[A]),/unclassified/i);
 await db.query("update flash_study_batch_private.account_mode set mode='batch' where user_id=$1",[A]);
 await db.query('insert into flash_study_batch_private.membership_epoch values($1,$2,$3,$4,$5)',[A,deck,card,modeEpoch,me]);
 await db.query('insert into flash_study_batch_private.score_epoch(user_id,card_id,mode_epoch,score_epoch) values($1,$2,$3,$4)',[A,card,modeEpoch,se]);
 await as(A);let got=await apply([grade]);assert.equal(got.receipts[0].outcome,'accepted');assert.equal(got.scores[0].scores.jp_to_en.pass,9);assert.equal(got.scores[0].scores.jp_to_en.total,11);assert.equal(got.scores[0].scores.custom,'keep');assert.equal(got.scores[0].reflexTotalMs,120);assert.equal(await counts(),3);
 got=await apply([grade]);assert.equal(got.receipts[0].outcome,'duplicate');assert.equal(got.scores[0].scores.jp_to_en.total,11);assert.equal(await counts(),3);
 for(const fn of [score,oldUpsert,direct,queued])await assert.rejects(fn(),/held/);
 await assert.rejects(db.query('insert into flash_study_batch_private.write_permit values($1,txid_current())',[A]),/permission denied/);
 await assert.rejects(db.query('select flash_study_batch_private.apply_study_grade_batch($1::jsonb)',[JSON.stringify([grade])]),/permission denied/);
 // Same outer transaction: wrapper removes permit before return, subsequent
 // stale absolute write fails instead of borrowing that trusted permit.
 await db.exec('begin');try{got=await apply([grade]);assert.equal(got.receipts[0].outcome,'duplicate');await assert.rejects(oldUpsert(),/held/);}finally{await db.exec('rollback');}
 await as(B);await assert.rejects(apply([grade]),/not activated/);
 await root();assert.equal(Number((await db.query('select count(*) as n from flash_study_batch_private.write_permit')).rows[0].n),0);
 await db.query("update flash_study_batch_private.account_mode set mode='paused' where user_id=$1",[A]);
 await as(A);await assert.rejects(apply([grade]),/not activated/);await assert.rejects(oldUpsert(),/held/);await assert.rejects(queued(),/held/);
 await root();await db.query("update flash_study_batch_private.account_mode set mode='batch' where user_id=$1",[A]);
 await as(A);got=await apply([grade]);assert.equal(got.receipts[0].outcome,'duplicate');assert.equal(got.scores[0].scores.jp_to_en.total,11);assert.equal(await counts(),3);
 await root();const persisted=(await db.query('select is_priority,scores_json,reflex_time_total_ms from public.user_scores where user_id=$1 and card_id=$2',[A,card])).rows[0];assert.equal(persisted.is_priority,true);assert.equal(persisted.scores_json.jp_to_en.tag,'preserve');assert.equal(Number(persisted.reflex_time_total_ms),120);
 }finally{await db.close();}
});
