import test from 'node:test';
import assert from 'node:assert/strict';
import {refundRequestPatch,refundDecision} from '../../server/src/refundNegotiation.js';
const now=new Date('2026-10-17T12:00:00Z');
const order={id:'order',buyer_id:'buyer',seller_id:'seller',status:'WAITING_DELIVERY',paid_at:now,server_now:now,refund_eligible_at:now,policy:{refund_response_hours:24}};
test('unshipped request uses server deadline and snapshots the seller response deadline',()=>{
 const patch=refundRequestPatch(order,'申请未发货退款');assert.equal(patch.refund_stage,'pending_seller');assert.equal(patch.refund_response_due_at.toISOString(),'2026-10-18T12:00:00.000Z');
 assert.throws(()=>refundRequestPatch({...order,refund_eligible_at:new Date(+now+1)},'退款'),/尚未达到/);
 assert.throws(()=>refundRequestPatch({...order,status:'DELIVERED'},'退款'),/未发货/);
});
test('only seller may make one immutable decision, stale or expired decisions cannot win',()=>{
 const pending={...order,status:'DISPUTED',refund_stage:'pending_seller',refund_response_due_at:new Date(+now+10000)};
 assert.equal(refundDecision(pending,'seller',{action:'agree'}),'agree');
 assert.throws(()=>refundDecision(pending,'buyer',{action:'agree'}),{status:403});
 assert.throws(()=>refundDecision(pending,'seller',{action:'reject',reason:''}),/理由/);
 assert.throws(()=>refundDecision(pending,'seller',{action:'agree',amount:999}),/参数/);
 assert.equal(refundDecision({...pending,refund_response_due_at:now},'seller',{action:'agree'}),'expired');
 assert.equal(refundDecision({...pending,refund_stage:'approved',refund_seller_decision:'agree',status:'REFUNDING'},'seller',{action:'agree'}),'already');
 assert.throws(()=>refundDecision({...pending,refund_stage:'platform_review',refund_seller_decision:'reject'},'seller',{action:'agree'}),/状态/);
});
