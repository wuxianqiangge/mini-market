const mockIdentity = require('./offline-identity.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
test('zero trade caps disable limits while positive caps still apply', async () => {
  const {defaults,tradeLimit}=await import('../server/src/riskPolicy.js');
  assert.equal(tradeLimit({ageDays:0,amountMinor:100000,dailyMinor:100000},{...defaults,new_trade_max:0,new_daily_max:0}),null);
  assert.equal(tradeLimit({ageDays:10,amountMinor:100000},{...defaults,trade_max:0}),null);
  assert.ok(tradeLimit({ageDays:0,amountMinor:101},{...defaults,new_trade_max:100}));
});
test('zero withdrawal caps allow positive amounts and unlimited counts',async()=>{
 const {defaults,withdrawalLimit}=await import('../server/src/riskPolicy.js');
 const p={...defaults,withdraw_min:0,withdraw_max:0,withdraw_daily_max:0,withdraw_daily_count:0};
 assert.equal(withdrawalLimit({amountMinor:1,dailyMinor:100000,dailyCount:100},p),null);
 for(const amountMinor of [0,-1,0.5])assert.ok(withdrawalLimit({amountMinor},p));
});
test('withdrawal rejects fees consuming the whole amount with a clear client error',async()=>{
 const {withdrawalAmounts}=await import('../server/src/trading.js');
 assert.deepEqual(withdrawalAmounts(1,0),{fee:0,net:1});
 assert.throws(()=>withdrawalAmounts(1,5000),e=>[400,409].includes(e.status) && /到账/.test(e.message));
 assert.deepEqual(withdrawalAmounts(2,5000),{fee:1,net:1});
});
test('zero pair thresholds disable their hold signals',async()=>{
 const {defaults,evaluateSignals}=await import('../server/src/riskPolicy.js');
 assert.equal(evaluateSignals({reciprocalCount:100,pairCount:100},{...defaults,reciprocal_limit:0,pair_limit:0}).hold,false);
 assert.equal(evaluateSignals({pairCount:5},defaults).hold,true);
});
test('zero seller response deadline stays null and seller can agree or reject',async()=>{
 const {refundRequestPatch,refundDecision}=await import('../server/src/refundNegotiation.js');
 const now=new Date('2026-10-18T00:00:00Z');
 const order={seller_id:'seller',status:'WAITING_DELIVERY',paid_at:now,server_now:now,refund_eligible_at:now,policy:{refund_response_hours:0}};
 const patch=refundRequestPatch(order,'refund');assert.equal(patch.refund_response_due_at,null);
 const pending={...order,...patch,status:'DISPUTED'};
 assert.equal(refundDecision(pending,'seller',{action:'agree'}),'agree');
 assert.equal(refundDecision(pending,'seller',{action:'reject',reason:'evidence'}),'reject');
 assert.throws(()=>refundDecision({...pending,policy:{refund_response_hours:24}},'seller',{action:'agree'}),{status:503});
 const legacy=refundRequestPatch({...order,policy:{}},'refund');assert.equal(legacy.refund_response_due_at.toISOString(),'2026-10-19T00:00:00.000Z');
});
test('cached WeChat prepay expires after two hours even with no platform deadline',async()=>{
 const {usableWechatPrepay}=await import('../server/src/wechatOrders.js');
 const now=new Date('2026-10-18T12:00:00Z');
 assert.equal(usableWechatPrepay({prepay_id:'p',created_at:'2026-10-18T10:00:01Z'},now),true);
 assert.equal(usableWechatPrepay({prepay_id:'p',created_at:'2026-10-18T10:00:00Z'},now),false);
 assert.equal(usableWechatPrepay({prepay_id:'p',created_at:'2026-10-17T10:00:00Z',prepay_created_at:'2026-10-18T11:59:00Z'},now),true);
 assert.equal(usableWechatPrepay({prepay_id:'p',created_at:null},now),false);
});
test('WeChat request omits its expiry when the platform deadline is disabled',async()=>{
 const {createWechatPayClient}=await import('../server/src/wechatPay.js');
 const {generateKeyPairSync}=require('node:crypto');const keys=generateKeyPairSync('rsa',{modulusLength:2048});const calls=[];
 const client=createWechatPayClient({appId:mockIdentity.appId,merchantId:mockIdentity.merchant,certificateSerial:'AB'.repeat(16),publicKeyId:'PUB_KEY_ID_TEST_FIXTURE_ONLY',apiV3Key:'a'.repeat(32),privateKey:keys.privateKey.export({format:'pem',type:'pkcs8'}),publicKey:keys.publicKey.export({format:'pem',type:'spki'}),publicBaseUrl:'https://payments.example.invalid'},
 {fetcher:async(url,options)=>{calls.push(JSON.parse(options.body));throw Error('isolated offline transport');}});
 await assert.rejects(client.prepay({outTradeNo:'zero',openid:'buyer',amount:100,expiresAt:null}));
 assert.equal(Object.hasOwn(calls[0],'time_expire'),false);
 await assert.rejects(client.prepay({outTradeNo:'positive',openid:'buyer',amount:100,expiresAt:'2026-10-18T12:30:00Z'}));
 assert.equal(calls[1].time_expire,'2026-10-18T12:30:00.000Z');
});
