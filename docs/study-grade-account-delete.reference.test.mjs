// REVIEW-ONLY reference model; no database, app imports or production wiring.
// Tests show required permit shape and ordering only, never SQL/role/cascade proof.
import assert from 'node:assert/strict';
import test from 'node:test';

const TABLE_KEYS = Object.freeze({
  'auth.users': ['id'],
  'public.user_scores': ['user_id', 'card_id'],
  'public.study_review_events': ['id', 'user_id'],
  'public.decks': ['id', 'user_id'],
  'public.deck_cards': ['deck_id', 'card_id'],
});
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
const key = (table,row) => {
  if (!own(TABLE_KEYS,table)) throw Error('unknown table');
  const parts = TABLE_KEYS[table].map(k=>{
    if (!own(row,k) || typeof row[k] !== 'string' || !row[k]) throw Error('incomplete row key');
    return row[k];
  });
  return JSON.stringify([table,...parts]);
};

// The wrapper is the *only* caller of this capability issuer. `verifyFreshSelf`
// and `withAccountLock` stand for server-side trusted operations, not client input.
// `captureRows` represents a trusted exact owned-row query under the same lock.
// This model purposely has no service-role/null-actor bypass.
function createDeleteReference({verifyFreshSelf,withAccountLock,captureRows}){
  async function selfDelete({actor,subject,session},performDelete){
    if (!actor || actor!==subject || !session || !await verifyFreshSelf({actor,subject,session})) throw Error('fresh owner proof required');
    return withAccountLock(subject,async transaction=>{
      if (!await verifyFreshSelf({actor,subject,session})) throw Error('owner proof changed while waiting');
      const rows = await captureRows(subject,transaction);
      if (!Array.isArray(rows)) throw Error('missing trusted manifest');
      const ownedDecks = new Set(rows.filter(r=>r.table==='public.decks').map(r=>r.row.id));
      const allowed = new Set();
      for(const {table,row} of rows){
        if (table==='auth.users') {
          if(row.id!==subject) throw Error('foreign account in manifest');
        } else if(table==='public.deck_cards') {
          if(!ownedDecks.has(row.deck_id)) throw Error('foreign deck in manifest');
        } else if(row.user_id!==subject) throw Error('foreign owner in manifest');
        const k=key(table,row);
        if(allowed.has(k)) throw Error('duplicate manifest row');
        allowed.add(k);
      }
      const parentKey=key('auth.users',{id:subject});
      if(!allowed.has(parentKey))throw Error('missing account row');
      let active=true;
      const grant=({tx,table,operation,row})=>{
        if(!active || tx!==transaction || operation!=='DELETE')throw Error('no exact active DELETE permit');
        if(!ownedDecks.has(row.deck_id) && table==='public.deck_cards')throw Error('foreign deck');
        const k=key(table,row);
        if(!allowed.delete(k))throw Error('row outside exact permit or repeated delete');
        return true;
      };
      try {
        const result=await performDelete({grant,transaction});
        if(allowed.size)throw Error('incomplete deletion: rollback fixture transaction');
        return result;
      } finally {active=false;allowed.clear();}
    });
  }
  return {selfDelete};
}

const A='account-A', B='account-B', D='deck-A', C='card-A';
const auth={actor:A,subject:A,session:'fresh-session-A'};
const manifest=[
  {table:'auth.users',row:{id:A}},
  {table:'public.decks',row:{id:D,user_id:A}},
  {table:'public.deck_cards',row:{deck_id:D,card_id:C}},
  {table:'public.user_scores',row:{user_id:A,card_id:C}},
  {table:'public.study_review_events',row:{user_id:A,id:'review-A'}}
];
function setup(overrides={}){
 const calls=[];
 const tx={};
 const api=createDeleteReference({
   verifyFreshSelf:async input=>{calls.push('verify');return input.actor===A&&input.session===auth.session;},
   withAccountLock:async (u,f)=>{assert.equal(u,A);calls.push('lock');return f(tx);},
   captureRows:async (u,t)=>{assert.equal(u,A);assert.equal(t,tx);calls.push('capture');return structuredClone(manifest);},
   ...overrides
 });
 const all=({grant,transaction})=>{for(const m of manifest)grant({...m,tx:transaction,operation:'DELETE'});calls.push('delete');return 'deleted';};
 return {api,calls,tx,all};
}

test('exact owner delete locks and rechecks before capturing descendants; parent first still permits known join',async()=>{
 const {api,calls,all}=setup();
 assert.equal(await api.selfDelete(auth,all),'deleted');
 assert.deepEqual(calls,['verify','lock','verify','capture','delete']);
});
test('null actor, cross-account or expired session cannot create a permit',async()=>{
 const {api,all}=setup();
 for(const request of [{...auth,actor:null},{...auth,subject:B},{...auth,session:'expired'}])
   await assert.rejects(api.selfDelete(request,all),/fresh owner proof/);
});
test('authorization changes while waiting for lock; capture or mutation never runs',async()=>{
 let verify=0, captured=false;
 const {api,all}=setup({verifyFreshSelf:async()=>++verify===1,captureRows:async()=>{captured=true;return manifest;}});
 await assert.rejects(api.selfDelete(auth,all),/proof changed/);
 assert.equal(captured,false);
});
test('trusted capture rejects missing parent, duplicate keys and foreign direct or indirect rows',async()=>{
 const variants=[manifest.slice(1),[...manifest,manifest[0]],[...manifest,{table:'public.user_scores',row:{user_id:B,card_id:C}}],[...manifest,{table:'public.deck_cards',row:{deck_id:'deck-B',card_id:C}}]];
 for(const rows of variants){
   const {api,all}=setup({captureRows:async()=>rows});
   await assert.rejects(api.selfDelete(auth,all),/missing account|duplicate|foreign/);
 }
});
test('permit grants delete only, exact transaction, exact row, and no truncate/admin fix',async()=>{
 const {api,all}=setup();
 await api.selfDelete(auth,async ({grant,transaction})=>{
   const good={...manifest[3],tx:transaction,operation:'DELETE'};
   for(const bad of [{...good,tx:{}},{...good,operation:'UPDATE'},{...good,operation:'TRUNCATE'},{...good,table:'public.master_cards'},{...good,row:{user_id:A,card_id:'another'}},{...good,row:{user_id:B,card_id:C}}])
     assert.throws(()=>grant(bad),/permit|unknown table|row outside/);
   return all({grant,transaction});
 });
});
test('exact row can be used once only; omitted row cannot report success',async()=>{
 const {api}=setup();
 await assert.rejects(api.selfDelete(auth,({grant,transaction})=>{
   const p={...manifest[0],tx:transaction,operation:'DELETE'};
   grant(p);grant(p);
 }),/repeated delete/);
 await assert.rejects(api.selfDelete(auth,({grant,transaction})=>grant({...manifest[0],tx:transaction,operation:'DELETE'})),/incomplete deletion/);
});
test('permit cannot leak after success or fail; transaction cleanup is required in real SQL',async()=>{
 const {api,all}=setup();
 let retained;
 await api.selfDelete(auth,scope=>{retained=scope;return all(scope);});
 assert.throws(()=>retained.grant({...manifest[0],tx:retained.transaction,operation:'DELETE'}),/no exact active/);
 await assert.rejects(api.selfDelete(auth,scope=>{retained=scope;throw Error('synthetic parent failure');}),/parent failure/);
 assert.throws(()=>retained.grant({...manifest[0],tx:retained.transaction,operation:'DELETE'}),/no exact active/);
});
