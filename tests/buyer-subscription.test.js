const test=require('node:test');const assert=require('node:assert/strict');
const {subscribeBuyerOrder}=require('../utils/buyerSubscriptions');
test('buyer subscription is voluntary and records only accepted template IDs',async()=>{
 let saved;const market={getBuyerSubscriptionConfig:()=>({enabled:true,templates:{delivery:'delivery-id',refund:'refund-id'}}),saveBuyerSubscription:async data=>{saved=data;}};
 const wx={requestSubscribeMessage:o=>{assert.deepEqual(o.tmplIds,['delivery-id','refund-id']);o.success({'delivery-id':'accept','refund-id':'reject'});}};
 const r=await subscribeBuyerOrder(market,wx,'order','WAITING_DELIVERY');assert.equal(r.accepted,1);assert.deepEqual(saved.accepted,['delivery']);
});
test('no available templates or declined subscriptions never report activation',async()=>{
 const market={getBuyerSubscriptionConfig:()=>({enabled:false,templates:{}}),saveBuyerSubscription:()=>assert.fail('must not save')};
 assert.equal((await subscribeBuyerOrder(market,{},'o','WAITING_DELIVERY')).unavailable,true);
 market.getBuyerSubscriptionConfig=()=>({enabled:true,templates:{delivery:'d',refund:'r'}});
 assert.equal((await subscribeBuyerOrder(market,{requestSubscribeMessage:o=>o.success({d:'reject',r:'reject'})},'o','DELIVERED')).accepted,0);
});
