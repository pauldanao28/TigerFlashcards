import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as helpers from "../src/lib/realLifeContexts.ts";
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

function harness() {
  const rows = new Map();
  let calls = 0, usage = 0, generated = 0;
  let allow = true, block = null, malformed = false;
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
    getGenerativeModel(){return {generateContent:async prompt=>{
      calls++;
      if(block)await block;
      const count=Number(prompt.match(/exactly (\d+)/)[1]);
      const group=Array.from({length:count},()=>fixture(++generated));
      return {response:{text:()=>JSON.stringify(malformed ? [fixture(1),fixture(1),fixture(1)] : group)}};
    }};}
  }
  const source = readFileSync(new URL("../src/app/api/real-life-contexts/route.ts", import.meta.url),"utf8");
  const {outputText} = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const module={exports:{}};
  const require=name=>{
    if(name==="node:crypto")return {randomUUID:()=>crypto.randomUUID()};
    if(name==="next/server")return {NextResponse:{json:(data,init)=>Response.json(data,init)}};
    if(name==="@supabase/supabase-js")return {createClient:()=>({from:table=>new Query(table)})};
    if(name==="@google/generative-ai")return {GoogleGenerativeAI:FakeAI};
    if(name==="@/lib/apiAuth")return {getAuthedUser:async()=>user};
    if(name==="@/lib/rateLimit")return {checkAndRecordUsage:async()=>{usage++;return {allowed:allow};}};
    if(name==="@/lib/realLifeContexts")return helpers;
    throw Error("Unexpected import "+name);
  };
  const original = process.env.GOOGLE_GEMINI_API_KEY;
  process.env.GOOGLE_GEMINI_API_KEY="mock-only";
  new Function("require","module","exports",outputText)(require,module,module.exports);
  const call = (action,count,overrides={})=>module.exports.POST(new Request("https://mock.invalid",{
    method:"POST",headers:{authorization:"Bearer mock-token"},body:JSON.stringify({
      cardId,expectedUserId:user?.id,level:"N4",action,expectedCount:count,...overrides,
    }),
  }));
  return {call, rows, get calls(){return calls}, get usage(){return usage}, setUser:v=>user=v, setAllowed:v=>allow=v,
    hold:promise=>block=promise, malformed:v=>malformed=v,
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
