import mockIdentity from '../offline-identity.cjs';
import test from 'node:test';import assert from 'node:assert/strict';
import {reconcilePaymentClosure,assertPaymentClient} from '../../server/src/paymentRecovery.js';
function fixture(patch={}){
 const p={out_trade_no:'fixed_original',appid:mockIdentity.appId,mchid:mockIdentity.merchant,payer_openid:'buyer',amount:'400',dispatch_count:'-1',prepay_rejected:false,...patch};
 let state='NOT_CREATED',failCreate=false,failClose=false,createAccepted=false;const calls=[];
 const client={identity:{appId:p.appid,merchantId:p.mchid},async prepay(body){calls.push(['create',body]);if(createAccepted)state='NOTPAY';if(failCreate)throw Error('create timeout');state='NOTPAY';return {prepay_id:'must_not_be_exposed'};},async closeOrder(no){calls.push(['close',no]);if(failClose)throw Error('close timeout');state='CLOSED';}};
 const order={paid_at:null,payment_expires_at:'2026-10-01T00:00:00Z'};
 return {p,order,client,calls,setState:v=>{state=v;},failCreate:()=>{failCreate=true;},failClose:()=>{failClose=true;},acceptCreate:()=>{createAccepted=true;},run:()=>reconcilePaymentClosure({payment:p,order,getClient:async()=>client,query:async()=>{calls.push(['query']);if(state==='SUCCESS')order.paid_at=new Date();return {trade_state:state};}})};
}
test('provably untouched reservation closes without provider calls',async()=>{const f=fixture({dispatch_count:'0'});assert.equal(await f.run(),'NEVER_SUBMITTED');assert.equal(f.calls.length,0);});
test('legacy missing remote order establishes same-number closure without exposing payment parameters',async()=>{const f=fixture();assert.equal(await f.run(),'RECOVERED_REMOTE_CLOSED');const body=f.calls.find(c=>c[0]==='create')[1];assert.deepEqual(body,{outTradeNo:'fixed_original',openid:'buyer',amount:400,expiresAt:f.order.payment_expires_at});assert.equal(f.calls.at(-1)[1],'fixed_original');});
test('only a verified first rejection can use the not-created shortcut',async()=>{const first=fixture({dispatch_count:'1',prepay_rejected:true});assert.equal(await first.run(),'FIRST_REJECTED_NOT_CREATED');assert.ok(!first.calls.some(c=>c[0]==='create'));for(const count of ['2','-1']){const f=fixture({dispatch_count:count,prepay_rejected:true});assert.equal(await f.run(),'RECOVERED_REMOTE_CLOSED');assert.ok(f.calls.some(c=>c[0]==='create'));}});
test('unknown creation or close outcomes never release the reservation',async()=>{const f=fixture();f.failCreate();await assert.rejects(f.run(),/timeout/);assert.ok(!f.calls.some(c=>c[0]==='close'));const g=fixture();g.failClose();await assert.rejects(g.run(),/timeout/);});
test('lost recovery creation response can close after a fresh NOTPAY query',async()=>{const f=fixture();f.acceptCreate();f.failCreate();assert.equal(await f.run(),'RECOVERED_REMOTE_CLOSED');});
test('payment racing closure records payment rather than cancellation',async()=>{const f=fixture();f.client.closeOrder=async()=>{f.setState('SUCCESS');throw Error('already paid');};assert.equal(await f.run(),null);assert.ok(f.order.paid_at);});
test('close timeout followed by verified CLOSED is final',async()=>{const f=fixture();f.client.closeOrder=async()=>{f.setState('CLOSED');throw Error('lost close response');};assert.equal(await f.run(),'REMOTE_CLOSED');});
test('merchant or app mismatch stops before any channel query or mutation',async()=>{for(const key of ['appId','merchantId']){const f=fixture();f.client.identity[key]='wrong';assert.throws(()=>assertPaymentClient(f.p,f.client),/身份/);await assert.rejects(f.run(),/身份/);assert.equal(f.calls.length,0);}});
