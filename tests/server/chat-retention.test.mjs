import test from 'node:test';import assert from 'node:assert/strict';
let createChatRetention;try{({createChatRetention}=await import('../../server/src/chatRetention.js'));}catch{}
test('chat cleanup is bounded, serialized, protects active or recently closed orders and scrubs replay copies',async()=>{
 assert.equal(typeof createChatRetention,'function');const sqls=[];
 const db={query:async(sql,args)=>{sqls.push(sql);if(sql.includes('pg_try_advisory'))return {rows:[{locked:true}]};if(sql.startsWith('SELECT m.id')){assert.deepEqual(args,[500]);return {rows:[{id:'1',sender_id:'a',recipient_id:'b'}]};}if(sql.includes('DELETE FROM messages')){assert.deepEqual(args,[['1']]);assert.match(sql,/interval '7 days'/);assert.match(sql,/dispute_status/);assert.match(sql,/completed_at/);assert.match(sql,/cancelled_at/);assert.match(sql,/refunded_at/);return {rows:[{id:'1',sender_id:'a',recipient_id:'b'}],rowCount:1};}return {rows:[],rowCount:1};}};
 const result=await createChatRetention({transaction:fn=>fn(db)})();assert.equal(result.deleted,1);assert.ok(sqls.some(s=>s.includes('UPDATE request_keys')&&s.includes('expired')));assert.equal(sqls.filter(s=>s.includes('pg_notify')).length,2);
});
test('overlapping cleanup skips and invalid batch sizes never query',async()=>{
 assert.equal(typeof createChatRetention,'function');let queries=0;const run=createChatRetention({transaction:fn=>fn({query:async()=>{queries++;return {rows:[{locked:false}]};}})});assert.deepEqual(await run(),{skipped:true,deleted:0});assert.equal(queries,2);await assert.rejects(run({limit:501}),/batch/);assert.equal(queries,2);
});

