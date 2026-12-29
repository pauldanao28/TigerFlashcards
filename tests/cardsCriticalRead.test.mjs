import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scopedReadToken,settleBeforeAbort} from '../src/lib/cardsCriticalRead.ts';
import {createCardsRequestGate,appendUniqueCards} from '../src/lib/cardsRequests.ts';
test('only the current authenticated user and a nonexpired session can read',()=>{
 const a={user:{id:'a'},access_token:'synthetic-example',expires_at:1234};
 assert.equal(scopedReadToken(a,'a',1000),'synthetic-example');
 for(const [s,u,time] of [[a,'b',1000],[null,'a',1000],[a,'a',1234000]])assert.throws(()=>scopedReadToken(s,u,time));
});
test('hard deadline settles a stuck prefetch promise; late result cannot resurrect it',async()=>{
 const c=new AbortController();let late;const pending=new Promise(resolve=>{late=resolve});
 const result=settleBeforeAbort(pending,c.signal);setTimeout(()=>c.abort(),5);
 await assert.rejects(result,/timed out/);late('late');
 await assert.rejects(result,/timed out/);
});
test('normal reads pass through and rejected requests do not masquerade as empty',async()=>{
 const c=new AbortController();
 assert.deepEqual(await settleBeforeAbort(Promise.resolve({data:[1]}),c.signal),{data:[1]});
 await assert.rejects(settleBeforeAbort(Promise.reject(new Error('network failure')),c.signal),/network failure/);
});
test('replacement requests abort stale work and append dedupes by card ID',async()=>{
 const gate=createCardsRequestGate();const a=gate.begin(false,500);const p=settleBeforeAbort(new Promise(()=>{}),a.controller.signal);const b=gate.begin(false,500);
 await assert.rejects(p,/cancelled/);assert.equal(gate.isCurrent(a),false);assert.equal(gate.finish(a),false);assert.equal(gate.finish(b),true);
 assert.deepEqual(appendUniqueCards([{id:'a'},{id:'b'}],[{id:'b'},{id:'c'}]),[{id:'a'},{id:'b'},{id:'c'}]);
});
