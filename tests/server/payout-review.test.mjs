import test from 'node:test';import assert from 'node:assert/strict';
import {reviewToken,verifyReviewToken,payoutErrorNote,assertPlatformPayoutReady} from '../../server/src/payoutReview.js';
const w={id:'w1',user_id:'u1',payout_revision:'2',amount:'100',net:'90',status:'pending',payout_channel:'wechat'};
test('channel-switch review is bound to its destination and cannot authorize ordinary payout',()=>{const options={secret:'test-secret',now:1000,targetChannel:'manual'},token=reviewToken(w,new Date().toISOString(),options);assert.equal(verifyReviewToken(token,w,{...options,now:2000}).targetChannel,'manual');assert.throws(()=>verifyReviewToken(token,w,{secret:'test-secret',now:2000}),/重新检测/);});
test('payout review confirmation binds withdrawal, revision, amounts, channel, report and expiry',()=>{
 const token=reviewToken(w,'2026-10-21T00:00:00Z',{secret:'test-secret',now:1000});
 assert.equal(verifyReviewToken(token,w,{secret:'test-secret',now:2000}).checkedAt,'2026-10-21T00:00:00Z');
 for(const changed of [{id:'other'},{user_id:'other'},{net:'80'},{payout_revision:'3'},{status:'failed'},{payout_channel:'manual'}])assert.throws(()=>verifyReviewToken(token,{...w,...changed},{secret:'test-secret',now:2000}),/重新检测/);
 assert.throws(()=>verifyReviewToken(token,w,{secret:'test-secret',now:62000}),/重新检测/);
 assert.throws(()=>verifyReviewToken(token+'x',w,{secret:'test-secret',now:2000}),/重新检测/);
});
test('insufficient balance is a useful notice and never a terminal failure assertion',()=>{
 assert.match(payoutErrorNote('NOT_ENOUGH'),/余额不足/);assert.match(payoutErrorNote('NOT_ENOUGH'),/原微信单/);
 assert.match(payoutErrorNote('SYSTEM_ERROR'),/待核查/);assert.doesNotMatch(payoutErrorNote('NOT_FOUND'),/余额不足/);
});
test('platform readiness refuses missing, stale, failed, unfinished or anomalous reports',async()=>{
 const good={report:{internalOk:true,sourceReviewRequired:false},checked_at:new Date(),failed:false,started_at:new Date(Date.now()-500),finished_at:new Date()};
 await assertPlatformPayoutReady({query:async()=>({rows:[good]})});
 for(const row of [undefined,{...good,checked_at:new Date(Date.now()-61000)},{...good,failed:true},{...good,finished_at:null},{...good,report:{internalOk:false}},{...good,report:{internalOk:true,sourceReviewRequired:true}}])await assert.rejects(assertPlatformPayoutReady({query:async()=>({rows:row?[row]:[]})}),/重新检测/);
});
