import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as helpers from "../src/lib/realLifeContexts.ts";
import * as limits from "../src/lib/aiLimits.ts";
const cardId = "11111111-1111-1111-1111-111111111111";
const userId = "22222222-2222-2222-2222-222222222222";
const otherId = "33333333-3333-3333-3333-333333333333";
const fixture = n => ({
  situation: `Situation at place ${n}`,
  challenge: `Ask a person about item ${n}`,
  hint: "Use a polite question.",
  answer: `これは品物${n}ですか。`,
  meaning: `Is this item ${n}?`,
  explanation: "A polite question.",
});

test("batches are capped at ten, and invalid or repeated content is rejected", () => {
  assert.deepEqual([0, 3, 6, 9, 10].map(helpers.batchSize), [3, 3, 3, 1, 0]);
  assert.equal(helpers.parseContexts([null]), null);
  assert.equal(helpers.parseContexts([{...fixture(1), hint: fixture(1).answer}]), null);
  assert.equal(helpers.parseContexts([{...fixture(1), answer: "English answer"}]), null);
  assert.equal(helpers.mergeGenerated([], [fixture(1), fixture(1), fixture(2)]), null);
  assert.equal(helpers.mergeGenerated([fixture(1)], [fixture(1), fixture(2), fixture(3)]), null);
  assert.equal(helpers.mergeGenerated([fixture(1)], [fixture(2)]), null);
  const prior = Array.from({length:9}, (_,i) => fixture(i));
  assert.equal(helpers.mergeGenerated(prior, [fixture(9)]).length, 10);
  assert.equal(helpers.mergeGenerated([...prior, fixture(9)], [fixture(10)]), null);
});

test("all English fields reject partial Japanese clues, including normalized compatibility kana", () => {
  const englishFields = ["situation", "challenge", "hint", "meaning", "explanation"];
  for (const field of englishFields) {
    for (const fragment of ["品物", "しな", "カタ", "ｶﾀ", "㋐", "ー", "々", "𠮷"]) {
      const mixed = {...fixture(1), [field]: `Try using ${fragment} politely.`};
      assert.equal(helpers.parseContexts([mixed]), null, `${field}: ${fragment}`);
      assert.equal(helpers.mergeGenerated([], [mixed, fixture(2), fixture(3)]), null);
    }
  }
  assert.deepEqual(helpers.parseContexts([fixture(1)]), [fixture(1)]);
});

function loadCommonJS(path, require) {
  const source=readFileSync(new URL(path,import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const module={exports:{}};
  new Function("require","module","exports",outputText)(require,module,module.exports);
  return module.exports;
}

function harness() {
  const rows = new Map();
  let calls = 0, usage = 0, generated = 0;
  let allow = true, block = null, malformed = false, mixedClue = false;
  let rawOverride = null;
  let meterFailure = null, profile = {is_admin:false,is_premium:false};
  let user = {id:userId};
  const keyOf = key => [key.user_id,key.card_id,key.level].join(":");
  class Query {
    constructor(table) { this.table=table; this.op="read"; this.key={}; this.filters={}; }
    select(){return this;}
    match(key) { this.key=key; return this; }
    eq(k,v){this.filters[k]=v;return this;}
    insert(v){this.op="insert";this.value=v;return this;}
    update(v){this.op="update";this.value=v;return this;}
    async maybeSingle(){
      if(this.table === "master_cards") return {data: this.filters.id === cardId ? {id:cardId,japanese:"品物",reading:"しなもの",english:"item",card_type:"vocabulary"} : null};
      if(this.op === "insert") {
        assert.equal(this.value.user_id,user.id);
        const k=keyOf(this.value);
        if(rows.has(k)) return {error:{code:"23505"}};
        const row={contexts:[],...this.value};rows.set(k,row);return {data:{...row}};
      }
      assert.equal(this.key.user_id,user.id);
      assert.equal(this.key.card_id,cardId);
      const k=keyOf(this.key), row=rows.get(k);
      if(this.op==="read") return {data: row ? structuredClone(row) : null};
      if(!row || Object.entries(this.filters).some(([k,v])=>row[k]!==v))return {data:null};
      const next={...row,...this.value};rows.set(k,next);
      return {data:structuredClone(next)};
    }
  }
  class FakeAI {
    getGenerativeModel(config){
      assert.equal(config.generationConfig.responseSchema.type, "ARRAY");
      assert.deepEqual(config.generationConfig.responseSchema.items.required, ["situation", "challenge", "hint", "answer", "meaning", "explanation"]);
      return {generateContent:async prompt=>{
      calls++;
      if(block)await block;
      const count=Number(prompt.match(/exactly (\d+)/)[1]);
      const group=Array.from({length:count},()=>fixture(++generated));
      if(mixedClue)group[0].hint="Try using 品物 politely.";
      return {response:{text:()=>rawOverride ?? JSON.stringify(malformed ? [fixture(1),fixture(1),fixture(1)] : group)}};
    }};}
  }
  // Use the actual production rate limiter, mocking only the Supabase adapter.
  // This catches a missing strict option at the route as well as a broken strict policy.
  const rateLimit=loadCommonJS("../src/lib/rateLimit.ts",name=>{
    if(name==="@/lib/aiLimits")return limits;
    if(name==="@supabase/supabase-js")return {createClient:()=>({
      from:table=>{
        assert.equal(table,"profiles");
        return {select:()=>({eq:()=>({maybeSingle:async()=>({data:profile})})})};
      },
      rpc:async(name,args)=>{
        assert.equal(name,"increment_ai_usage");
        assert.equal(args.p_user_id,userId);
        assert.equal(args.p_endpoint,"quiz_sentences");
        assert.equal(args.p_by_amount,1);
        usage++;
        if(meterFailure==="error")return {data:null,error:{message:"mock unavailable"}};
        if(meterFailure==="throw")throw Error("mock unavailable");
        if(meterFailure==="missing")return {data:null,error:null};
        if(meterFailure==="zero")return {data:0,error:null};
        return {data:allow?usage:100,error:null};
      }
    })};
    throw Error("Unexpected limiter import "+name);
  });
  const require=name=>{
    if(name==="node:crypto")return {randomUUID:()=>crypto.randomUUID()};
    if(name==="next/server")return {NextResponse:{json:(data,init)=>Response.json(data,init)}};
    if(name==="@supabase/supabase-js")return {createClient:()=>({from:table=>new Query(table)})};
    if(name==="@google/generative-ai")return {GoogleGenerativeAI:FakeAI,SchemaType:{ARRAY:"ARRAY",OBJECT:"OBJECT",STRING:"STRING"}};
    if(name==="@/lib/apiAuth")return {getAuthedUser:async()=>user};
    if(name==="@/lib/rateLimit")return rateLimit;
    if(name==="@/lib/realLifeContexts")return helpers;
    throw Error("Unexpected import "+name);
  };
  const original = process.env.GOOGLE_GEMINI_API_KEY;
  process.env.GOOGLE_GEMINI_API_KEY="mock-only";
  const route=loadCommonJS("../src/app/api/real-life-contexts/route.ts",require);
  const call = (action,count,overrides={})=>route.POST(new Request("https://mock.invalid",{
    method:"POST",headers:{authorization:"Bearer mock-token"},body:JSON.stringify({
      cardId,expectedUserId:user?.id,level:"N4",action,expectedCount:count,...overrides,
    }),
  }));
  return {call, rows, get calls(){return calls}, get usage(){return usage}, setUser:v=>user=v, setAllowed:v=>allow=v,
    hold:promise=>block=promise, malformed:v=>malformed=v, mixedClue:v=>mixedClue=v, setRaw:v=>rawOverride=v,
    setMeterFailure:v=>meterFailure=v, setProfile:v=>profile=v, rateLimit,
    restore:()=>{if(original===undefined)delete process.env.GOOGLE_GEMINI_API_KEY;else process.env.GOOGLE_GEMINI_API_KEY=original;}};
}
test("authenticated loads/stale requests never generate; explicit batches persist 3+3+3+1 and isolate level/account", async()=>{
  const h=harness();
  try{
    assert.deepEqual((await (await h.call("load")).json()).contexts,[]);
    assert.equal(h.calls,0);
    assert.equal((await h.call("generate",0,{expectedUserId:otherId})).status,400);
    for(const [count,next] of [[0,3],[3,6],[6,9],[9,10]]){
      const response=await h.call("generate",count);
      assert.equal(response.status,200);
      assert.equal((await response.json()).contexts.length,next);
    }
    assert.equal(h.calls,4);
    assert.equal(h.usage,4);
    for(const response of [await h.call("load"),await h.call("generate",0),await h.call("generate",10)]){
      assert.equal((await response.json()).contexts.length,10);
    }
    assert.equal(h.calls,4);
    assert.deepEqual((await (await h.call("load",undefined,{level:"N3"})).json()).contexts,[]);
    h.setUser({id:otherId});
    assert.deepEqual((await (await h.call("load")).json()).contexts,[]);
    h.setUser(null);
    assert.equal((await h.call("generate",0)).status,401);
  }finally{h.restore();}
});
test("parallel requests are fenced before usage, failure unlocks without partial results",async()=>{
  const h=harness();
  try{
    let finish;
    h.hold(new Promise(resolve=>finish=resolve));
    const first=h.call("generate",0);
    while(h.calls===0)await new Promise(resolve=>setTimeout(resolve,1));
    const concurrent=await h.call("generate",0);
    assert.equal(concurrent.status,409);
    assert.equal(h.usage,1);
    finish();
    assert.equal((await first).status,200);
    h.hold(null);
    h.setAllowed(false);
    assert.equal((await h.call("generate",3)).status,429);
    assert.equal(h.calls,1);
    h.setAllowed(true);h.malformed(true);
    assert.equal((await h.call("generate",3)).status,502);
    assert.equal((await (await h.call("load")).json()).contexts.length,3);
    h.malformed(false);
    assert.equal((await h.call("generate",3)).status,200);
    assert.equal((await (await h.call("load")).json()).contexts.length,6);
  }finally{h.restore();}
});
test("usage RPC failure and invalid meter data stop every paid call and release the lease", async()=>{
  const h=harness();
  try{
    h.setMeterFailure("error");
    assert.equal((await h.call("generate",0)).status,503);
    assert.equal(h.calls,0);
    assert.equal(h.usage,1);
    assert.deepEqual((await (await h.call("load")).json()).contexts,[]);
    assert.equal(h.usage,1);
    h.setMeterFailure(null);
    const first=await h.call("generate",0);
    assert.equal(first.status,200);
    const saved=(await first.json()).contexts;
    assert.equal(saved.length,3);
    assert.equal(h.calls,1);
    for(const failure of ["error","throw","missing","zero"]){
      h.setMeterFailure(failure);
      assert.equal((await h.call("generate",3)).status,503);
      assert.equal(h.calls,1);
      assert.deepEqual((await (await h.call("load")).json()).contexts,saved);
      for(const row of h.rows.values())assert.equal(row.lease_token,null);
    }
    h.setMeterFailure(null);
    assert.equal((await h.call("generate",3)).status,200);
    assert.equal(h.calls,2);
  }finally{h.restore();}
});

test("only strict usage callers fail closed; existing limits and admin exemption remain", async()=>{
  const h=harness();
  try{
    h.setMeterFailure("error");
    const legacy=await h.rateLimit.checkAndRecordUsage(userId,"quiz_sentences");
    assert.deepEqual(legacy,{allowed:true,limit:8,used:0});
    const strict=await h.rateLimit.checkAndRecordUsage(userId,"quiz_sentences",1,{failClosed:true});
    assert.deepEqual(strict,{allowed:false,limit:8,used:0,unavailable:true});
    h.setMeterFailure(null);
    h.setProfile({is_admin:false,is_premium:true});
    const premium=await h.rateLimit.checkAndRecordUsage(userId,"quiz_sentences",1,{failClosed:true});
    assert.equal(premium.limit,30);
    assert.equal(premium.allowed,true);
    h.setProfile({is_admin:true,is_premium:false});
    h.setMeterFailure("error");
    const before=h.usage;
    assert.equal((await h.call("generate",0)).status,200);
    assert.equal(h.usage,before);
  }finally{h.restore();}
});

test("mixed Japanese clue is never saved; independent valid entries survive without a second AI call", async()=>{
  const h=harness();
  try{
    assert.equal((await h.call("generate",0)).status,200);
    const saved=(await (await h.call("load")).json()).contexts;
    h.mixedClue(true);
    const partial=await h.call("generate",3);
    assert.equal(partial.status,200);
    const data=await partial.json();
    assert.match(data.notice,/Saved 2 of 3/);
    assert.deepEqual(data.contexts.slice(0,3),saved);
    assert.equal(data.contexts.length,5);
    assert.equal(h.calls,2);
    assert.equal(h.usage,2);
    assert.equal(helpers.parseContexts(data.contexts).length,5);
    assert.ok(data.contexts.every(c=>!c.hint.includes("品物")));
    assert.deepEqual((await (await h.call("load")).json()).contexts,data.contexts);
    h.mixedClue(false);
    assert.equal((await h.call("generate",5)).status,200);
    assert.equal((await (await h.call("load")).json()).contexts.length,8);
  }finally{h.restore();}
});

test("migration and UI contract: own-row RLS, server-only writes, explicit generation and hidden reference",()=>{
  const sql=readFileSync(new URL("../supabase/migrations/20261229142100_add_real_life_context_cache.sql",import.meta.url),"utf8");
  assert.match(sql,/primary key \(user_id, card_id, level\)/);
  assert.match(sql,/jsonb_array_length\(contexts\) <= 10/);
  assert.match(sql,/enable row level security/);
  assert.match(sql,/revoke all .* authenticated/);
  assert.match(sql,/grant select .* to authenticated/);
  assert.match(sql,/\(select auth.uid\(\)\) = user_id/);
  assert.doesNotMatch(sql,/create (or replace )?function|drop (table|column|function)/i);
  const ui=readFileSync(new URL("../src/components/RealLifeContexts.tsx",import.meta.url),"utf8");
  assert.match(ui,/I tried aloud · Reveal answer/);
  assert.match(ui,/revealed && <div/);
  assert.match(ui,/\(v \+ 1\) % contexts.length/);
  assert.match(ui,/request\("generate", contexts.length\)/);
  assert.match(ui,/void request\("load"\)/);
  const detail=readFileSync(new URL("../src/components/CardDetailModal.tsx",import.meta.url),"utf8");
  assert.match(detail,/Example/);
  assert.match(detail,/Use in real life/);
});

test("realistic N3 mold output: wrapped JSON, quoted target in post-reveal explanation and unsafe pre-reveal fragment",()=>{
  const mold = [
    { situation:"You find black mold in the bathroom.",challenge:"Tell your landlord there is mold on the wall.",hint:"Use the pattern for something being present.",answer:"壁にカビが生えています。",meaning:"There is mold growing on the wall.",explanation:"「カビ」 is used for mold or mildew; the progressive describes its current state." },
    { situation:"Someone offers you old bread.",challenge:"Explain why you cannot eat the bread.",hint:"Mention that it has mold on it.",answer:"パンにカビが生えているので、食べられません。",meaning:"I cannot eat it because the bread has mold.",explanation:"The causal clause explains your reason." },
    { situation:"Your friend asks about cleaning.",challenge:"Ask them to remove the mold.",hint:"Say カビを取って.",answer:"カビを取ってくれませんか。",meaning:"Could you remove the mold?",explanation:"A polite request." }
  ];
  assert.equal(helpers.mergeGenerated([],mold),null); // reproduces previous all-or-nothing failure
  const decoded=helpers.decodeGenerated(JSON.stringify({contexts:mold}));
  assert.equal(decoded.length,3);
  const result=helpers.collectGenerated([],decoded,"カビ");
  assert.equal(result.added,2);
  assert.equal(result.rejected,1);
  assert.match(result.contexts[0].explanation,/the target word/);
  assert.equal(result.contexts[0].answer,mold[0].answer);
  assert.equal(helpers.parseContexts(result.contexts).length,2);
  assert.equal(helpers.collectGenerated([], [{...mold[0],hint:"Try カビ."}],"カビ").added,0);
  assert.equal(helpers.collectGenerated([], [{...mold[0],explanation:"カビ means 黒い菌."}],"カビ").added,0);
  assert.equal(helpers.decodeGenerated("not JSON"),null);
  const prior=Array.from({length:9},(_,i)=>fixture(i));
  assert.equal(helpers.collectGenerated(prior,[fixture(9),fixture(10)],"品物").contexts.length,10);
});

test("invalid response format and no safe contexts are explicit failures; both retain cache and release lease", async()=>{
  const h=harness();
  try{
    h.setRaw("unreadable model response");
    const unreadable=await h.call("generate",0);
    assert.equal(unreadable.status,502);
    assert.match((await unreadable.json()).error,/unreadable format/);
    h.setRaw(JSON.stringify([1,2,3]));
    const invalid=await h.call("generate",0);
    assert.equal(invalid.status,502);
    assert.match((await invalid.json()).error,/no new safe, distinct contexts/);
    assert.deepEqual((await (await h.call("load")).json()).contexts,[]);
    for(const row of h.rows.values())assert.equal(row.lease_token,null);
    assert.equal(h.calls,2);
    h.setRaw(null);
    assert.equal((await h.call("generate",0)).status,200);
    assert.equal(h.calls,3);
  }finally{h.restore();}
});

test("Study expanded back and Cards details share the exact component/key; switch views reuses saved cache",async()=>{
  const flash=readFileSync(new URL("../src/components/Flashcard.tsx",import.meta.url),"utf8");
  const detail=readFileSync(new URL("../src/components/CardDetailModal.tsx",import.meta.url),"utf8");
  assert.match(flash,/showDetails && typeof document !== "undefined" && createPortal/);
  assert.match(flash,/<RealLifeContexts key=\{`\$\{userId\}:\$\{card.id\}`\} userId=\{userId\} cardId=\{card.id\} defaultLevel=\{card.jlpt_level\}/);
  assert.match(detail,/<RealLifeContexts key=\{`\$\{user.id\}:\$\{card.id\}`\} userId=\{user.id\} cardId=\{card.id\} defaultLevel=\{card.jlpt_level\}/);
  assert.match(flash,/onClick=\{\(\) => setPracticeKey/);
  const h=harness();
  try{
    // Cards opens and explicitly generates, Study opens with the same composite key.
    const cardsResponse=await h.call("generate",0,{level:"N3"});
    const cards=(await cardsResponse.json()).contexts;
    const study=(await (await h.call("load",undefined,{level:"N3"})).json()).contexts;
    assert.deepEqual(study,cards);
    assert.equal(h.calls,1);
    assert.equal(h.usage,1);
  } finally {h.restore();}
});
