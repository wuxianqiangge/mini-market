const test=require('node:test'),assert=require('node:assert/strict');
test('popular search cache coalesces reads and expires; invalidation rejects old in-flight cache publication',async()=>{
 const {createPopularSearchCache}=await import('../server/src/popularSearches.js');let now=0,calls=0,pending;
 const cache=createPopularSearchCache({query:async()=>{calls++;return new Promise(r=>{pending=r;});},now:()=>now,ttlMs:30000});
 const a=cache.read(),b=cache.read();assert.equal(calls,1);pending({rows:[{term:'怪物'}]});assert.deepEqual(await a,['怪物']);assert.deepEqual(await b,['怪物']);await cache.read();assert.equal(calls,1);
 now=30001;const old=cache.read();assert.equal(calls,2);cache.invalidate();pending({rows:[{term:'旧记录'}]});await old;
 const fresh=cache.read();assert.equal(calls,3);pending({rows:[]});assert.deepEqual(await fresh,[]);
});
