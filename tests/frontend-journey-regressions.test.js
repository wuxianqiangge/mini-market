const mockIdentity = require('./offline-identity.cjs');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function page(file,market,extra={}){
 if(market.isServer&&!market.hasSession)market.hasSession=()=>!!market.getProfile?.();
 let definition;const navigation=[],storage={};
 const wx={getStorageSync:k=>storage[k],setStorageSync:(k,v)=>{storage[k]=v;},removeStorageSync:k=>delete storage[k],navigateTo:v=>navigation.push(v),navigateBack(){},setNavigationBarTitle(){},showToast(){}};
 const access={requireMarketProfile:()=>{if(market.getProfile()?.nickname)return true;wx.navigateTo({url:'/pages/profile/setup'});return false;},requireTradingProfile:()=>{const p=market.getProfile();if(p?.nickname && (!p.phoneRequired || p.phoneBound))return true;wx.navigateTo({url:'/pages/profile/setup'});return false;},isOwnListing:(g,p)=>g?.sellerId===p?.userId};
 const context={Page:v=>{definition=v;},wx,...extra};
 // Resolve remaining shared utilities from their actual location.
 context.require=name=>name.endsWith('/market')?market:name.endsWith('/serverPage')?d=>d:name.endsWith('/marketAccess')?access:name.endsWith('/customNavigation')?()=>({}):require(require('node:path').resolve(require('node:path').dirname(require('node:path').resolve(file)),name));
 vm.runInNewContext(fs.readFileSync(file,'utf8'),context);
 return {...definition,data:{...definition.data},setData(v,callback){Object.assign(this.data,v);callback?.();},navigation,storage};
}
const event=(id)=>({currentTarget:{dataset:{id}}});

test('withdrawal modal cannot submit after account expiry, switch or leaving the page',async()=>{
 for(const action of ['expired','switch','hide']){
  let profile={userId:'self',nickname:'Self'},modal,writes=0;
  const market={isServer:true,getProfile:()=>profile,getWallet:()=>({withdrawablePoints:1000,totalPoints:1000}),getWithdrawalPolicy:()=>({minimum:1,feeBps:1000}),requestWithdrawal:async()=>{writes++;return {ok:true};},errorToast(){}};
  const p=page('pages/points/index.js',market,{wx:{showModal:o=>{modal=o;},showToast(){},getStorageSync(){},setStorageSync(){},removeStorageSync(){}}});p.payoutVisible=true;p.setData({withdrawalAmount:'1'});p.submitWithdrawal();assert.ok(modal);
  if(action==='hide')p.onHide();else profile=action==='switch'?{userId:'other',nickname:'Other'}:null;
  let staleUi=0;const setData=p.setData;p.setData=function(value,callback){staleUi++;return setData.call(this,value,callback);};
  await modal.success({confirm:true});assert.equal(writes,0,action);assert.equal(staleUi,0,action);
  p.refreshWallet=()=>{};p.onShow();assert.equal(p.data.withdrawing,false);
 }
});
test('all personal orders hide cancelled entries but the cancelled filter and direct link remain usable',()=>{
 const p=page('pages/orders/index.js',{isServer:true,getServerNow:()=>0});
 p.setData({rawOrders:[{id:'active',status:'WAITING_DELIVERY'},{id:'cancelled',status:'CANCELLED'},{id:'done',status:'COMPLETED'}]});
 p.updateCountdown();assert.deepEqual(Array.from(p.data.orders,o=>o.id),['active','done']);
 p.setData({filter:'CANCELLED'});p.updateCountdown();assert.deepEqual(Array.from(p.data.orders,o=>o.id),['cancelled']);
 p.focusOrderId='active';p.setData({filter:'all'});p.updateCountdown();assert.deepEqual(Array.from(p.data.orders,o=>o.id),['active','done']);
});
test('message order navigation keeps surrounding orders and focuses without loading a single-order-only page',async()=>{const target=mockIdentity.sampleId(3),items=[{id:'nearby',status:'COMPLETED'},{id:target,status:'WAITING_DELIVERY'}];const p=page('pages/orders/index.js',{isServer:true,getProfile:()=>({userId:'u'}),getServerNow:()=>0,loadOrderContext:async()=>({role:'seller',status:'all',items,nextCursor:null,previousCursor:null}),loadOrder:()=>assert.fail('must keep list'),getSupportWechat:()=>'',getBalance:()=>0});p.onLoad({orderId:target,role:'seller'});await p.refresh();assert.deepEqual(Array.from(p.data.orders,o=>o.id),['nearby',target]);assert.equal(p.data.focusId,target);});
test('initial focus scrolls even through poller preservation and subsequent polling replaces hidden or changed loaded rows',async()=>{
 const target=mockIdentity.sampleId(3),scroll=[];const market={isServer:true,getProfile:()=>({userId:'u'}),getServerNow:()=>0,getSupportWechat:()=>'',getBalance:()=>0,loadOrderContext:async()=>({role:'buyer',status:'all',items:[{id:target,status:'WAITING_DELIVERY'},{id:'hidden',status:'COMPLETED'}]}),refreshOrderContext:async rows=>{assert.equal(rows.length,2);return [{id:target,status:'DELIVERED'}];}};
 const p=page('pages/orders/index.js',market,{wx:{pageScrollTo:x=>scroll.push(x)}});p.onLoad({orderId:target});await p.refresh(true,true);assert.equal(scroll[0].selector,'#order-'+target);await p.refresh(true,true);assert.deepEqual(Array.from(p.data.orders,o=>o.status),['DELIVERED']);assert.equal(scroll.length,1);
});
test('message heading stays in one row below the native capsule with matching compiled styles',()=>{
 const css=fs.readFileSync('pages/message/index.less','utf8');
 assert.doesNotMatch(css,/flex:1 0 100%/);assert.match(css,/\.message-head\s*\{[^}]*flex-wrap:nowrap/s);
 assert.equal(css,fs.readFileSync('pages/message/index.wxss','utf8'));
 assert.doesNotMatch(fs.readFileSync('pages/message/index.wxml','utf8'),/离开小程序后暂不会收到外部订单推送/);
});
test('guest chat sends require profile before creating a locked pending message',async()=>{
 let sent=0;const p=page('pages/chat/index.js',{isServer:true,getProfile:()=>({userId:'guest'}),addChatMessage:async()=>{sent++;throw Object.assign(new Error('profile required'),{status:403});},requestKey:()=> 'request-key',errorToast(){}});
 p.onLoad({userId:'peer'});p.setData({input:'hello'});await p.sendMessage();
 assert.equal(sent,0);assert.equal(p.data.pendingSend,false);assert.match(p.navigation[0]?.url,/profile\/setup/);
});
test('a definite rejected chat send unlocks editing while preserving its text',async()=>{
 const p=page('pages/chat/index.js',{isServer:true,getProfile:()=>({userId:'self',nickname:'Self'}),addChatMessage:async()=>{throw Object.assign(new Error('missing peer'),{status:404});},requestKey:()=> 'request-key',errorToast(){}});
 p.onLoad({userId:'peer'});p.setData({input:'hello'});await p.sendMessage();assert.equal(p.data.pendingSend,false);assert.equal(p.pending,null);assert.equal(p.data.input,'hello');
});
test('chat entered before setup stores subsequent sends under the completed user identity',async()=>{
 let profile=null,stored;const p=page('pages/chat/index.js',{isServer:true,getProfile:()=>profile,requestKey:()=> 'request-key',addChatMessage:async()=>{stored=Object.keys(p.storage);return {id:'1'};}});
 p.onLoad({userId:'peer'});profile={userId:'self',nickname:'Self'};p.setData({input:'hello'});await p.sendMessage();assert.deepEqual(stored,['market_pending_message_self_peer']);
});
test('both order roles can open the actual counterparty conversation',()=>{
 const p=page('pages/orders/index.js',{});p.setData({rawOrders:[{id:'order',buyerId:'buyer',sellerId:'seller',counterpartyName:'Other'}],role:'buyer'});
 p.contactCounterparty(event('order'));assert.match(p.navigation[0].url,/userId=seller/);p.setData({role:'seller'});p.contactCounterparty(event('order'));assert.match(p.navigation[1].url,/userId=buyer/);
 assert.match(fs.readFileSync('pages/orders/index.wxml','utf8'),/bindtap="contactCounterparty"/);
});
for(const change of ['clear','input'])test('a pending search cannot overwrite '+change,async()=>{
 let finish;const p=page('pages/search/index.js',{isServer:true,search:()=>new Promise(r=>finish=r),getPopularSearches:()=>[]});p.setData({searchValue:'old'});const work=p.search();
 if(change==='clear')p.clearInput();else p.onInput({detail:{value:'new'}});finish([{id:'old'}]);await work;
 assert.equal(p.data.searchValue,change==='clear'?'':'new');assert.equal(p.data.submitted,false);assert.equal(p.data.results.length,0);
});
test('search uses the last result cursor when loading the next result range',async()=>{
 const calls=[];const rows=Array.from({length:20},(_,i)=>({id:String(i),catalogCursor:'cursor-'+i}));const p=page('pages/search/index.js',{isServer:true,search:async(...args)=>{calls.push(args);return calls.length===1?rows:[];},getPopularSearches:()=>[],searchPageSize:20});p.setData({searchValue:'term'});await p.search();await p.onReachBottom();assert.equal(calls[1][2],'cursor-19');
});
test('homepage pagination continues to filter the selected category',async()=>{
 const p=page('pages/home/index.js',{isServer:true,loadMoreGoods:async()=>{},getGoods:()=>[{id:'m',category:'怪物',stock:1},{id:'o',category:'其他',stock:1}]});p.setData({activeCategory:'怪物'});await p.onReachBottom();assert.deepEqual(Array.from(p.data.goods,g=>g.id),['m']);
});
test('edit form resumes after completing phone setup without becoming a new listing',()=>{
 const profile={userId:'self',nickname:'Self',phoneRequired:true,phoneBound:false};const good={id:'good',sellerId:'self',name:'Existing',price:1,stock:1,category:'怪物',revision:'2',image:'https://example/image'};
 const p=page('pages/release/index.js',{isServer:true,getProfile:()=>profile,getListingById:()=>good});p.onLoad({id:'good'});assert.equal(p.editingId,undefined);p.onShow();assert.equal(p.navigation.length,1);profile.phoneBound=true;p.onShow();assert.equal(p.editingId,'good');assert.equal(p.data.title,'Existing');assert.equal(p.data.isEditing,true);
});
test('order background refresh requests enough authoritative pages to preserve the loaded range',async()=>{
 let count;const p=page('pages/orders/index.js',{isServer:true,getProfile:()=>({userId:'self'}),loadMyOrders:async(role,filter,reset,target)=>{count=target;return [];},getSupportWechat:()=>'',getBalance:()=>0});p.setData({rawOrders:Array.from({length:100},(_,id)=>({id:String(id)}))});await p.refresh(true,true);assert.equal(count,100);
});
test('authoritative chat refresh preserves retained older messages and the reader anchor',async()=>{
 const p=page('pages/chat/index.js',{isServer:true,getProfile:()=>null});p.onLoad({userId:'peer'});p.visible=true;p.atBottom=false;p.olderCursor='10';p.setData({anchor:'msg-15',messages:[{id:'1',content:'expired'},{id:'15',content:'reading'}],hasOlder:true});
 await p.applyMessages({items:[{id:'30',content:'latest'}],nextCursor:'30',oldestRetainedId:'10'},true);
 assert.deepEqual(Array.from(p.data.messages,m=>m.id),['15','30']);assert.equal(p.data.anchor,'msg-15');assert.equal(p.olderCursor,'10');
 await p.applyMessages({items:[],nextCursor:null,oldestRetainedId:null},true);assert.equal(p.data.messages.length,0);assert.equal(p.data.hasOlder,false);
});
