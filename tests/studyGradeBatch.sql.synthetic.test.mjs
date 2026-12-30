// Isolated synthetic PostgreSQL-compatible fixture; no production connector.
// Requires dev-only PGlite 0.3.14. The fake role selector is fixture-only;
// single connection cannot establish real concurrent lock or live ACL behavior.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
const sql=readFileSync(new URL("../docs/study-grade-batch-preparatory.draft.sql",import.meta.url),"utf8");
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),deck=id(3),otherDeck=id(4),card=id(5),seedCard=id(6),otherCard=id(7),modeEpoch=id(8),me=id(9),se=id(10),device=id(11),seedMe=id(12),seedSe=id(13),overflowCard=id(14),overflowMe=id(15),overflowSe=id(16);
const stat=(pass=0,fail=0,total=0,percent=0)=>({pass,fail,total,percent});
const zero={jp_to_en:stat(),en_to_jp:stat()};
const start=Date.now()-600000,earlier=new Date(start).toISOString(),later=new Date(start+60000).toISOString(),latest=new Date(start+120000).toISOString();
const grade=(eventId,seq,when=latest,direction="jp_to_en",passed=true,reflexMs=20,overrides={})=>({account:A,eventId:id(eventId),deviceId:device,seq,deckId:deck,cardId:card,membershipEpoch:me,scoreEpoch:se,reviewedAt:when,action:{kind:"grade",direction,passed,...(reflexMs===undefined?{}:{reflexMs})},...overrides});
const seed=(eventId,seq,overrides={})=>({account:A,eventId:id(eventId),deviceId:device,seq,deckId:deck,cardId:seedCard,membershipEpoch:seedMe,scoreEpoch:seedSe,reviewedAt:latest,action:{kind:"known_seed"},...overrides});
const fp=e=>JSON.stringify([e.account,e.eventId,e.deviceId,e.seq,e.deckId,e.cardId,e.membershipEpoch,e.scoreEpoch,e.reviewedAt,e.action.kind,...(e.action.kind==="grade"?[e.action.direction,e.action.passed,e.action.reflexMs??null]:[])]);
test("disabled default, exact UUID receipt, atomic deltas/history, owner/member/epoch, no false legacy or seed review",async()=>{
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
 await db.query("insert into auth.users values($1),($2)",[A,B]);
 await db.query("insert into public.master_cards values($1),($2),($3),($4)",[card,seedCard,otherCard,overflowCard]);
 await db.query("insert into public.decks(id,user_id,title) values($1,$2,'Own'),($3,$4,'Other')",[deck,A,otherDeck,B]);
 await db.query("insert into public.deck_cards(deck_id,card_id) values($1,$2),($1,$3),($1,$4),($5,$6)",[deck,card,seedCard,overflowCard,otherDeck,otherCard]);
 const baseline={jp_to_en:{...stat(2,1,3,67),tag:"preserve"},en_to_jp:stat(),custom:"keep"};
 await db.query("insert into public.user_scores(user_id,card_id,scores_json,is_priority,prioritized_at,last_reviewed_at,updated_at,reflex_time_total_ms,reflex_attempts) values($1,$2,$3::jsonb,true,$4,$4,$4,100,2)",[A,card,JSON.stringify(baseline),earlier]);
 await db.query("insert into public.user_scores(user_id,card_id,scores_json) values($1,$2,$3::jsonb),($4,$5,$3::jsonb),($1,$6,$7::jsonb)",[A,seedCard,JSON.stringify(zero),B,otherCard,overflowCard,JSON.stringify({jp_to_en:stat(0,0,9007199254740991,0),en_to_jp:stat()})]);
 const as=async u=>{await db.exec("reset role;set role authenticated");await db.query("select set_config('request.jwt.claim.sub',$1,false)",[u])};
 const root=()=>db.exec("reset role");
 const apply=async events=>{const r=(await db.query("select public.apply_study_grade_batch($1::jsonb) as value",[JSON.stringify(events)])).rows[0].value;return typeof r==="string"?JSON.parse(r):r};
 const count=async table=>Number((await db.query("select count(*) as n from "+table)).rows[0].n);
 await as(A);await assert.rejects(apply([grade(100,1)]),/not activated/i);
 await assert.rejects(db.query("select * from flash_study_batch_private.grade_receipts"),/permission denied/i);
 await root();
 // Synthetic fixture ONLY simulates later independently approved mode/epoch
 // activation. Production draft contains no seed/activation or legacy gate.
 await db.query("insert into flash_study_batch_private.account_mode(user_id,mode,mode_epoch,legacy_drained_at,boundary_verified_at,boundary_revision) values($1,'batch',$2,now(),now(),'fixture-only')",[A,modeEpoch]);
 await db.query("insert into flash_study_batch_private.membership_epoch values($1,$2,$3,$4,$5),($1,$2,$6,$4,$7),($1,$2,$8,$4,$9)",[A,deck,card,modeEpoch,me,seedCard,seedMe,overflowCard,overflowMe]);
 await db.query("insert into flash_study_batch_private.score_epoch(user_id,card_id,mode_epoch,score_epoch) values($1,$2,$3,$4),($1,$5,$3,$6),($1,$7,$3,$8)",[A,card,modeEpoch,se,seedCard,seedSe,overflowCard,overflowSe]);
 // Actual prior legacy review before both new grades, and one ambiguous UUID.
 await db.query("insert into public.study_review_events(user_id,card_id,direction,passed,reviewed_at,client_event_id) values($1,$2,'jp_to_en',true,$3,$4)",[A,card,earlier,id(150)]);
 await as(B);await assert.rejects(apply([grade(100,1)]),/invalid grade event/i);await assert.rejects(apply([grade(100,1,latest,"jp_to_en",true,20,{account:B})]),/not activated/i);
 await as(A);
 const one=grade(100,1,latest),two=grade(101,2,later,"en_to_jp",false,undefined);delete two.action.reflexMs;
 let got=await apply([one,two]);assert.deepEqual(got.receipts.map(x=>x.outcome),["accepted","accepted"]);assert.equal(got.receipts[0].fingerprint,fp(one));assert.equal(got.receipts[1].fingerprint,fp(two));
 const sc=got.scores[0];assert.equal(sc.revision,2);assert.deepEqual(sc.scores.jp_to_en,{pass:3,fail:1,total:4,percent:75,tag:"preserve"});assert.deepEqual(sc.scores.en_to_jp,stat(0,1,1,0));assert.equal(sc.reflexTotalMs,120);assert.equal(sc.reflexAttempts,3);assert.equal(sc.updatedAt,latest);assert.equal(sc.scores.custom,"keep");
 got=await apply([one,two]);assert.deepEqual(got.receipts.map(x=>x.outcome),["duplicate","duplicate"]);assert.equal(got.scores[0].revision,2);
 got=await apply([grade(100,1,latest,"jp_to_en",true,21)]);assert.equal(got.receipts[0].outcome,"conflict");
 got=await apply([grade(102,1)]);assert.match(got.receipts[0].reason,/sequence/i);
 got=await apply([grade(150,9)]);assert.match(got.receipts[0].reason,/Legacy review UUID/i);
 got=await apply([grade(103,3,latest,"jp_to_en",true,20,{deckId:otherDeck,cardId:otherCard})]);assert.match(got.receipts[0].reason,/Deck ownership/i);
 got=await apply([grade(104,4,latest,"jp_to_en",true,20,{scoreEpoch:id(999)})]);assert.match(got.receipts[0].reason,/Score epoch/i);
 got=await apply([seed(105,5)]);assert.equal(got.receipts[0].outcome,"accepted");assert.equal(got.scores[0].scores.jp_to_en.total,5);
 got=await apply([seed(106,6)]);assert.equal(got.receipts[0].outcome,"already-reviewed");assert.equal(got.scores[0].revision,1);
 await assert.rejects(apply([grade(107,7),grade(108,8,latest,"jp_to_en",true,1,{cardId:overflowCard,membershipEpoch:overflowMe,scoreEpoch:overflowSe})]),/counters exhausted/i);
 await assert.rejects(apply([grade(109,10),grade(110,11,latest,"jp_to_en",true,20,{action:{kind:"grade",direction:null,passed:true}})]),/Invalid grade event/i);
 await root();
 assert.equal(await count("flash_study_batch_private.grade_receipts"),4);
 assert.equal(await count("public.study_review_events"),3);
 const existing=(await db.query("select is_priority,prioritized_at,last_reviewed_at,scores_json from public.user_scores where user_id=$1 and card_id=$2",[A,card])).rows[0];
 assert.equal(existing.is_priority,true);assert.equal(new Date(existing.prioritized_at).toISOString(),earlier);assert.equal(new Date(existing.last_reviewed_at).toISOString(),earlier);assert.equal(existing.scores_json.jp_to_en.total,4);
 const histories=(await db.query("select client_event_id,reviewed_at,previous_reviewed_at from public.study_review_events where client_event_id in($1,$2) order by reviewed_at",[id(100),id(101)])).rows;
 assert.equal(new Date(histories[0].reviewed_at).toISOString(),later);assert(histories.every(x=>new Date(x.previous_reviewed_at).toISOString()===earlier));
 await db.query("update flash_study_batch_private.score_epoch set score_epoch=$1 where user_id=$2 and card_id=$3",[id(22),A,card]);
 await as(A);got=await apply([one]);assert.match(got.receipts[0].reason,/Score epoch/i);
 await root();await db.query("delete from public.deck_cards where deck_id=$1 and card_id=$2",[deck,card]);await as(A);got=await apply([grade(111,12)]);assert.match(got.receipts[0].reason,/Card membership/i);
 await root();await db.exec("set role anon");
 await assert.rejects(apply([grade(111,12)]),/permission denied/i);
 }finally{await db.close();}
});
