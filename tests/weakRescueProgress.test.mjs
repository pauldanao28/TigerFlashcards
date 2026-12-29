import test from "node:test";import assert from "node:assert/strict";
import {finalizeRescueRound,rescueProgress,recurringRescuePairs} from "../src/lib/weakRescueProgress.ts";
const a="00000000-0000-0000-0000-000000000001",b="00000000-0000-0000-0000-000000000002",c="00000000-0000-0000-0000-000000000003";
const day="2026-12-29",start=Date.parse("2026-12-29T15:59:00Z");
test("finish day identity, unique attempts, missed practice independent from mastery",()=>{
 const round=finalizeRescueRound(a,start,[{cardId:a,wrongChoice:" go   away "},{cardId:a,wrongChoice:"other"},{cardId:b}],true);
 assert.equal(round.study_date,day);assert.deepEqual(round.completed_card_ids,[a,b]);assert.deepEqual(round.wrong_pairs,[{card_id:a,choice:"go away"}]);
 assert.deepEqual(finalizeRescueRound(b,start,[{cardId:a,wrongChoice:"go away"}],false).completed_card_ids,[]);
 assert.equal(finalizeRescueRound(c,start,[{cardId:a}],false),null);
});
test("unique daily progress with pending vs confirmed and expanding eligible pool",()=>{
 assert.deepEqual(rescueProgress([a,b,b],[a],[a,b]),{total:2,confirmed:1,practised:2,pending:1,remaining:[],percent:100});
 assert.deepEqual(rescueProgress([a,b,c],[a,b]),{total:3,confirmed:2,practised:2,pending:0,remaining:[c],percent:66});
});
test("recurring pairs survive midnight; duplicate round and unavailable words ignored; 30 days only",()=>{
 const r1=finalizeRescueRound(a,start,[{cardId:a,wrongChoice:"go away"},{cardId:b,wrongChoice:"other"}],false);
 const r2=finalizeRescueRound(b,start-86400000,[{cardId:a,wrongChoice:"go away"},{cardId:b,wrongChoice:"other"}],true);
 const old=finalizeRescueRound(c,start-31*86400000,[{cardId:a,wrongChoice:"go away"}],true);
 const rows=recurringRescuePairs([r1,r2,r1,old],day,new Set([a]));
 assert.equal(rows.length,1);assert.equal(rows[0].attempts,2);assert.equal(rows[0].last_day,day);
});
