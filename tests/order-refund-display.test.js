const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function helpers(){const context={require:()=>({}),Date};vm.createContext(context);vm.runInContext(fs.readFileSync('pages/orders/index.js','utf8').split('Page(')[0],context);return context;}
test('refund entry remains visible before eligibility, and awaiting shipment never displays refund completion rules',()=>{
 const h=helpers(),now=Date.parse('2026-10-17T14:00:00Z');const d=h.orderDisplay({status:'WAITING_DELIVERY',refundEligibleAt:now+3600000,shipDueAt:now+1000},now);
 assert.equal(d.canRequestRefund,true);assert.match(d.refundHint,/2026年10月17日 23:00/);assert.doesNotMatch(d.countdown,/交付剩余|发货剩余/);
 const template=fs.readFileSync('pages/orders/index.wxml','utf8');assert.ok(!template.includes('现金退款原路返回微信'));assert.ok(!template.includes('服务器订单'));
});
test('seller negotiation and channel refund show different progress and only their permitted actions',()=>{
 const h=helpers(),now=Date.now();const pending=h.orderDisplay({status:'DISPUTED',disputeStatus:'open',refundStage:'pending_seller',refundResponseDueAt:now+3600000},now);
 assert.equal(pending.canRespondRefund,true);assert.match(pending.statusText,/等待卖家/);
 const refunded=h.orderDisplay({status:'REFUNDED',paymentChannel:'WECHAT'},now);assert.match(refunded.refundProgress,/微信原路退款已确认/);
});

test('disabled automatic deadlines do not appear expired or about to settle',()=>{
 const h=helpers(),now=Date.now();
 assert.match(h.orderDisplay({status:'PENDING_PAYMENT',paymentExpiresAt:null},now).countdown,/未启用支付超时/);
 assert.match(h.orderDisplay({status:'DELIVERED',receiptDueAt:null},now).countdown,/买家确认收货/);
 assert.doesNotMatch(h.orderDisplay({status:'DELIVERED',receiptDueAt:null},now).countdown,/即将|后自动/);
 const pending=h.orderDisplay({status:'DISPUTED',refundStage:'pending_seller',refundResponseDueAt:null},now);
 assert.match(pending.countdown,/未启用自动超时/);assert.equal(pending.canRespondRefund,true);
});
