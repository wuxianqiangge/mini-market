const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const storage={};let nav=[],modal,toasts=[];
global.wx={getStorageSync:k=>storage[k] ?? '',setStorageSync:(k,v)=>{storage[k]=v;},removeStorageSync:k=>delete storage[k],navigateTo:v=>nav.push(v),showModal:v=>{modal=v;},showToast:v=>toasts.push(v)};
let definition;global.Page=d=>{definition=d;};
const market=require('../utils/market');require('../pages/orders/index');
const template=fs.readFileSync(require.resolve('../pages/orders/index.wxml'),'utf8');
const actionStates=[...template.matchAll(/data-status="([^"]+)" bindtap="advance"/g)].map(m=>m[1]);
function page(role){nav=[];modal=null;return {...definition,data:{...definition.data,role},setData(v){this.data={...this.data,...v};}};}
test('seller delivery button opens a confirmation without a delivery form',()=>{
 const p=page('seller');p.advance({currentTarget:{dataset:{id:'delivery-order',status:actionStates[0]}}});
 assert.equal(modal?.title,'确认已发货？');assert.deepEqual(nav,[]);
});
test('buyer receipt button uses actual WXML state and opens confirmation',()=>{
 const p=page('buyer');p.advance({currentTarget:{dataset:{id:'receipt-order',status:actionStates[1]}}});
 assert.equal(modal?.title,'确认已收到商品？');assert.equal(modal.cancelText,'尚未收到');
 assert.match(fs.readFileSync('pages/orders/index.js','utf8'),/未收到商品请勿提前确认/);
});
test('pending cancellation from page returns inventory once without deducting any points',async()=>{
 for(const k of Object.keys(storage))delete storage[k];market.saveProfile({nickname:'买家7'});market.saveBalance(5);
 storage.mini_market_goods=[{id:'cancel-good',name:'土拨鼠',priceMinor:100,stock:1,sellerId:'other-seller',category:'怪物'}];
 market.checkoutGood('cancel-good','page-cancel-order');const before=market.getWallet();const p=page('buyer');await p.refresh();
 p.cancelOrder({currentTarget:{dataset:{id:'page-cancel-order'}}});await modal.success({confirm:true});
 assert.equal(market.getCurrentGoods('cancel-good').stock,1);assert.equal(market.getOrders()[0].status,'CANCELLED');assert.deepEqual(market.getWallet(),before);
 p.cancelOrder({currentTarget:{dataset:{id:'page-cancel-order'}}});await modal.success({confirm:true});assert.equal(market.getCurrentGoods('cancel-good').stock,1);
});

test('order page has complaint and timed unshipped refund entries without delivery evidence forms',()=>{assert.ok(!template.includes('投诉 / 售后'));assert.ok(!template.includes('交付记录 / 状态记录'));assert.ok(!template.includes('bindtap="viewEvidence"'));assert.ok(template.includes('data-kind="refund"'));assert.ok(template.includes('item.canRequestRefund'));assert.ok(template.includes('>投诉</view>'));});
test('complaint freezes the order before showing administrator WeChat',async()=>{
 for(const k of Object.keys(storage))delete storage[k];market.saveProfile({nickname:'买家7'});market.saveBalance(5);
 storage.mini_market_goods=[{id:'complaint-good',name:'土拨鼠',priceMinor:100,stock:1,sellerId:'seller-complaint',category:'怪物'}];
 market.checkoutGood('complaint-good','complaint-page-order');market.payOrder('complaint-page-order','CONSUMPTION');
 const p=page('buyer');await p.refresh();p.openDispute({currentTarget:{dataset:{id:'complaint-page-order',kind:'complaint'}}});
 await modal.success({confirm:true,content:'商品未收到'});
 assert.equal(market.getOrders()[0].status,'DISPUTED');assert.equal(market.getOrders()[0].disputeStatus,'open');
 assert.match(modal.title,/冻结/);assert.match(modal.content,/xxxxxxxxx/);
 assert.equal(market.confirmReceipt('complaint-page-order'),false);assert.match(p.data.orders[0].countdown,/冻结/);
});


test('successful complaint still displays administrator when subsequent refresh fails',async()=>{
 for(const k of Object.keys(storage))delete storage[k];market.saveProfile({nickname:'买家7'});market.saveBalance(5);
 storage.mini_market_goods=[{id:'complaint-refresh-good',name:'土拨鼠',priceMinor:100,stock:1,sellerId:'seller-complaint-refresh',category:'其他'}];
 market.checkoutGood('complaint-refresh-good','complaint-refresh-order');market.payOrder('complaint-refresh-order','CONSUMPTION');
 const p=page('buyer');await p.refresh();p.refresh=async()=>{throw new Error('网络刷新失败');};p.openDispute({currentTarget:{dataset:{id:'complaint-refresh-order'}}});
 await modal.success({confirm:true,content:'未收到商品'});
 assert.equal(market.getOrders()[0].status,'DISPUTED');assert.match(modal.title,/投诉已提交/);assert.match(modal.content,/xxxxxxxxx/);assert.match(p.data.orders[0].countdown,/冻结/);
});
