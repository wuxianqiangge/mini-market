import test from 'node:test';
import assert from 'node:assert/strict';
import {createGoodsVisibility} from '../../server/src/goodsVisibility.js';

test('missing setting defaults to visible and concurrent checks share one read',async()=>{
 let queries=0;const service=createGoodsVisibility({read:async()=>{queries++;return null;}});
 assert.deepEqual(await Promise.all(Array.from({length:30},()=>service.hidden())),Array(30).fill(false));assert.equal(queries,1);
});
test('temporary hiding expires without timer or database writes',async()=>{
 let now=1000,writes=0;const service=createGoodsVisibility({now:()=>now,read:async()=>({settings:{hidden:true,until:new Date(2000).toISOString()},revision:1}),write:async()=>{writes++;}});
 assert.equal(await service.hidden(),true);now=2000;assert.equal(await service.hidden(),false);assert.equal(writes,0);
});
test('save validates duration, invalidates cached reads, and never accepts client expiry',async()=>{
 let row=null;const service=createGoodsVisibility({now:()=>1000,read:async()=>row,write:async(v)=>{row={settings:v.settings,revision:1};return row;}});
 await service.hidden();await assert.rejects(service.save({hidden:true,hours:0,revision:0},'admin'));
 const r=await service.save({hidden:true,hours:24,revision:0,until:'2099-01-01'},'admin');
 assert.equal(Date.parse(r.settings.until),86401000);assert.equal(await service.hidden(),true);
 await service.save({hidden:false,hours:24,revision:1},'admin');assert.equal(await service.hidden(),false);
});
test('an old in-flight read cannot replace a freshly saved setting',async()=>{
 let resolve;const service=createGoodsVisibility({read:()=>new Promise(r=>resolve=r),write:async v=>({settings:v.settings,revision:1})});
 const old=service.hidden();await service.save({hidden:true,hours:24,revision:0},'admin');resolve(null);await old;assert.equal(await service.hidden(),true);
});
