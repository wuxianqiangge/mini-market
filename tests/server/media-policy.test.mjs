import test from 'node:test';import assert from 'node:assert/strict';
import {encodeImageVariants} from '../../server/src/images.js';
test('each media preset has a lower independent size and byte budget',async()=>{
 const calls=[];const processor=()=>({metadata:async()=>({format:'jpeg',width:640,height:480}),clone(){return {rotate(){return this},resize(o){this.size=o.width;return this},jpeg(o){this.quality=o.quality;return this},async toBuffer(){calls.push([this.size,this.quality]);return Buffer.alloc(this.size===96?7000:this.size===320?35000:140000)}}}});
 await assert.rejects(encodeImageVariants(Buffer.alloc(10),processor),/压缩/);
 assert.ok(calls.some(([size])=>size===640));assert.ok(calls.every(([size])=>size<=640));
});

test('small views use thumbnails without changing immutable order snapshots or revealing closed sellers',async()=>{
 const {orderView}=await import('../../server/src/catalog.js');const o={id:'id',buyer_id:'buyer',seller_id:'seller',price:100,status:'WAITING_DELIVERY',snapshot:{title:'goods',image:'original',seller:'seller'},created_at:new Date(),paid_at:new Date()};const views=new Map([['original',{listUrl:'thumb'}]]);
 assert.equal(orderView(o,'buyer',views).listImage,'thumb');assert.equal(o.snapshot.image,'original');assert.equal(orderView(o,'buyer').listImage,'original');assert.equal(orderView({...o,seller_closed_at:new Date()},'buyer',views).listImage,'');
});

test('detail rejects outputs at 50KB even when they fit the previous 80KiB limit',async()=>{
 const processor=()=>({metadata:async()=>({format:'jpeg',width:640,height:480}),clone(){return {rotate(){return this},resize(o){this.size=o.width;return this},jpeg(){return this},async toBuffer(){return Buffer.alloc(this.size>320?50000:100);}}}});
 await assert.rejects(encodeImageVariants(Buffer.alloc(10),processor),/压缩/);
});
test('detail starts at quality50 and keeps the established list and avatar presets',async()=>{
 const calls=[];const processor=()=>({metadata:async()=>({format:'jpeg',width:640,height:480}),clone(){return {rotate(){return this},resize(o){this.size=o.width;return this},jpeg(o){this.quality=o.quality;return this},async toBuffer(){calls.push([this.size,this.quality]);return Buffer.alloc(100);}}}});
 await encodeImageVariants(Buffer.alloc(10),processor);assert.deepEqual(calls,[[640,50],[320,52],[96,48]]);
});

test('input and output budgets enforce strict 50000-byte boundary',async()=>{let calls=0;const processor=()=>{calls++;return {metadata:async()=>({format:'jpeg',width:640,height:480}),clone(){return {rotate(){return this},resize(o){this.size=o.width;return this},jpeg(){return this},async toBuffer(){return Buffer.alloc(this.size>320?49999:100);}}}};};await assert.rejects(encodeImageVariants(Buffer.alloc(50000),processor),/50 KB/);assert.equal(calls,0);const views=await encodeImageVariants(Buffer.alloc(49999),processor);assert.equal(views.detail.length,49999);assert.equal(views.list.length,100);assert.equal(views.avatar.length,100);});

test('list and avatar byte limits remain enforced independently of detail',async()=>{
 for(const target of ['list','avatar']){let phase;const processor=()=>({metadata:async()=>({format:'jpeg',width:640,height:480}),clone(){return {rotate(){return this},resize(o){if(o.width===640)phase='detail';if(o.width===320)phase='list';if(o.width===96)phase='avatar';return this},jpeg(){return this},async toBuffer(){return Buffer.alloc(phase===target?(target==='list'?30721:6145):100);}}}});await assert.rejects(encodeImageVariants(Buffer.alloc(10),processor),/压缩/);}
});
