const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const subscriptions=require('../utils/buyerSubscriptions');
function fixture(pageName,{payment={ok:true},enabled=true}={}){
 let definition,userId='buyer',native,modal;
 const saved=[],toasts=[],navigation=[];
 const market={isServer:true,getProfile:()=>({userId}),getBuyerSubscriptionConfig:()=>({enabled,templates:{delivery:'d',refund:'r'}}),
  saveBuyerSubscription:async value=>saved.push(value),getWallet:()=>({spendablePoints:0}),getBalance:()=>0,getOrders:()=>[],getCurrentGoods:()=>null,
  checkoutGood:async()=>({ok:true,order:{id:'paid-order',status:'PENDING_PAYMENT'}}),payOrder:async()=>payment,errorToast:error=>toasts.push(error.message)};
 const wx={getStorageSync:()=>'',setStorageSync(){},removeStorageSync(){},showToast:o=>toasts.push(o.title),navigateTo:o=>navigation.push(o.url),
  showModal:o=>{modal=o;},requestSubscribeMessage:o=>{native=o;}};
 vm.runInNewContext(fs.readFileSync(`pages/${pageName}/index.js`,'utf8'),{Page:d=>{definition=d;},wx,require:path=>{
  if(path.endsWith('/market'))return market;
  if(path.endsWith('/marketAccess'))return {requireTradingProfile:()=>true,isOwnListing:()=>false};
  if(path.endsWith('/paymentChoice'))return async()=> 'WECHAT';
  if(path.endsWith('/paymentResult'))return require('../utils/paymentResult');
  if(path.endsWith('/buyerSubscriptions'))return subscriptions;
  if(path.endsWith('/serverPage'))return d=>d;
  if(path.endsWith('/publicSharing'))return require('../utils/publicSharing');
  if(path.endsWith('/homeSharing'))return require('../utils/homeSharing');
  throw Error(path);
 }});
 const page={...definition,data:{...definition.data,rawOrders:[{id:'paid-order',status:'PENDING_PAYMENT'}],good:{id:'g',category:'其他',priceMinor:100}},setData(value){Object.assign(this.data,value);},refresh:async()=>{},loadData(){}};
 return {page,market,wx,saved,toasts,navigation,modal:()=>page.data.paymentSubscriptionPrompt?{success:choice=>choice.confirm?page.acceptPaymentSubscription():page.skipPaymentSubscription()}:modal,native:()=>native,setUser:id=>{userId=id;},pay:()=>pageName==='goods'?page.buyNow():page.payOrder({currentTarget:{dataset:{id:'paid-order'}}})};
}
for(const pageName of ['goods','orders']){
 test(`${pageName}: confirmed payment offers optional reminders before navigation`,async()=>{
  const f=fixture(pageName);const paying=f.pay();await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.modal(),'successful payment should offer reminders');assert.equal(f.native(),undefined);
  assert.equal(f.navigation.length,0);
  f.modal().success({confirm:true});assert.deepEqual(f.native().tmplIds,['d','r']);
  f.native().success({d:'accept',r:'reject'});await paying;
  assert.deepEqual(f.saved[0].accepted,['delivery']);
  if(pageName==='goods')assert.deepEqual(f.navigation,['/pages/orders/index']);
 });
 test(`${pageName}: failed, cancelled and unknown payment never prompt`,async()=>{
  for(const payment of [{ok:false,reason:'pending'},{ok:false,reason:'cancelled'},{ok:false,reason:'expired'},{}, {ok:'true'}]){
   const f=fixture(pageName,{payment});await f.pay();assert.equal(f.modal(),undefined);assert.equal(f.native(),undefined);
  }
 });
 test(`${pageName}: unavailable reminder configuration does not interrupt payment`,async()=>{
  const f=fixture(pageName,{enabled:false});await f.pay();assert.equal(f.modal(),undefined);
  if(pageName==='goods')assert.equal(f.navigation.length,1);
 });
 test(`${pageName}: account changed while paying does not offer previous buyer subscription`,async()=>{
  const f=fixture(pageName);f.market.payOrder=async()=>{f.setUser('new-buyer');return {ok:true};};await f.pay();assert.equal(f.modal(),undefined);assert.equal(f.saved.length,0);
 });
}
test('automatic payment offer is once per buyer/order, cancellation keeps manual entry usable',async()=>{
 assert.equal(typeof subscriptions.offerBuyerPaymentSubscription,'function');
 const f=fixture('orders');const paying=f.pay();await new Promise(resolve=>setImmediate(resolve));
 const duplicate=await subscriptions.offerBuyerPaymentSubscription(f.market,f.wx,'paid-order',{ok:true},'buyer',f.page);
 assert.equal(duplicate.skipped,true);f.modal().success({confirm:false});await paying;assert.equal(f.saved.length,0);
 const manual=subscriptions.subscribeBuyerOrder(f.market,f.wx,'paid-order','WAITING_DELIVERY');
 f.native().success({d:'accept',r:'accept'});assert.equal((await manual).accepted,2);
});
test('payment reminder offer uses page buttons to provide a fresh bindtap action',async()=>{
 const f=fixture('orders');const paying=f.pay();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.page.data.paymentSubscriptionPrompt,true);
 const markup=fs.readFileSync('utils/paymentSubscription.wxml','utf8');
 const handlers=[...markup.matchAll(/bindtap="([^"]+)"/g)].map(match=>match[1]);
 assert.ok(handlers.includes('acceptPaymentSubscription'));assert.ok(handlers.includes('skipPaymentSubscription'));
 f.page.skipPaymentSubscription();await paying;assert.equal(f.page.data.paymentSubscriptionPrompt,false);
});
test('account changes while native authorization is open discard the old result',async()=>{
 const f=fixture('orders');const subscribing=subscriptions.subscribeBuyerOrder(f.market,f.wx,'paid-order','WAITING_DELIVERY');
 f.setUser('new-buyer');f.native().success({d:'accept',r:'accept'});
 const result=await subscribing;assert.equal(result.accepted,0);assert.equal(f.saved.length,0);
});
test('native rejection and declined offer preserve successful purchase navigation',async()=>{
 for(const action of ['decline','fail']){
  const f=fixture('goods');const paying=f.pay();await new Promise(resolve=>setImmediate(resolve));assert.ok(f.modal());
  f.modal().success({confirm:action!=='decline'});
  if(action==='fail')f.native().fail({errMsg:'requestSubscribeMessage:fail'});
  await paying;assert.equal(f.saved.length,0);assert.equal(f.navigation.length,1);
 }
});
for(const pageName of ['goods','orders'])test(`${pageName}: leaving payment offer settles the action and ignores late authorization`,async()=>{
 const f=fixture(pageName);const paying=f.pay();await new Promise(resolve=>setImmediate(resolve));assert.ok(f.modal());
 f.page.acceptPaymentSubscription();assert.ok(f.native());f.page.onHide();await paying;
 f.native().success({d:'accept',r:'accept'});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.page.data.paymentSubscriptionPrompt,false);assert.equal(f.saved.length,0);assert.equal(f.navigation.length,0);
});
test('subscription write never silently logs in and requires the original buyer',async()=>{
 let calls=0;const context={module:{exports:{}},require:()=>({baseUrl:'https://market.example.invalid'}),wx:{login:()=>{calls++;},request:()=>{calls++;}}};
 vm.runInNewContext(fs.readFileSync('utils/serverMarket.js','utf8'),context);
 await assert.rejects(context.module.exports.saveBuyerSubscription({orderId:'old-order',accepted:['delivery']},'old-buyer'),{code:'AUTH_REQUIRED'});assert.equal(calls,0);
});

test('a late authorization callback cannot close a later order offer',async()=>{
 const f=fixture('orders');const first=f.pay();await new Promise(resolve=>setImmediate(resolve));
 f.page.acceptPaymentSubscription();const oldNative=f.native();f.page.onHide();await first;
 f.page.paymentSubscriptionHidden=false;
 const second=subscriptions.offerBuyerPaymentSubscription(f.market,f.wx,'next-order',{ok:true},'buyer',f.page);
 oldNative.success({d:'accept',r:'accept'});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.page.data.paymentSubscriptionPrompt,true);assert.equal(f.saved.length,0);
 f.page.skipPaymentSubscription();await second;
});
test('manual order subscriptions ignore results and failures after hide, unload or account switch',async()=>{
 for(const exit of ['hide','unload','account'])for(const outcome of ['success','fail']){
  const f=fixture('orders');f.page.data.rawOrders[0].status='WAITING_DELIVERY';
  const subscribing=f.page.subscribeReminders({currentTarget:{dataset:{id:'paid-order'}}});assert.ok(f.native());
  if(exit==='account')f.setUser('new-buyer');else f.page[exit==='hide'?'onHide':'onUnload']();
  if(outcome==='success')f.native().success({d:'accept',r:'accept'});else f.native().fail({errMsg:'requestSubscribeMessage:fail'});
  await subscribing;assert.equal(f.saved.length,0,`${exit} must not save old authorization`);assert.deepEqual(f.toasts,[],`${exit} must not display stale feedback`);
 }
});
