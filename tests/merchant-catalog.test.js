const mockIdentity = require('./offline-identity.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
test('ranked cursor binds score, exact timestamp, generation and normalized search scope',async()=>{
 const {catalogPaging,catalogCursor,catalogScope}=await import('../server/src/catalogPaging.js');
 const id=mockIdentity.sampleId(1),q=new URLSearchParams({q:'CAT  Monster',category:'怪物',sort:'performance'});
 const scope=catalogScope(q,'performance'),row={id,cursor_at:'2026-10-19 00:00:00.123456+00',rank_score:7150,rank_generation:'12'};
 const cursor=catalogCursor(row,scope);q.set('cursor',cursor);const page=catalogPaging(q);assert.equal(page.generation,'12');assert.equal(page.score,7150);assert.equal(page.at,row.cursor_at);
 q.set('q','other');assert.throws(()=>catalogPaging(q));
 q.set('q','CAT  Monster');q.set('sort','latest');assert.throws(()=>catalogPaging(q));
 const old=catalogCursor({id,cursor_at:row.cursor_at});assert.throws(()=>catalogPaging(new URLSearchParams({cursor:old,sort:'performance'})));
 assert.equal(catalogPaging(new URLSearchParams({cursor:old,sort:'latest'})).id,id);
});
