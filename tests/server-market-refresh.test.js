const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function fixture({guest=false}={}) {
  const pending=[];
  let logins=0;const storage=guest?{}:{mini_session_v1:'a'.repeat(64)};
  const snapshot={profile:{userId:'test-user'},wallet:{spendablePoints:0},listings:[],serverTime:Date.now()};
  const context={module:{exports:{}},require:()=>({baseUrl:'https://market.example.invalid'}),wx:{
    getStorageSync:key=>storage[key],setStorageSync:(key,value)=>{storage[key]=value;},removeStorageSync:key=>{delete storage[key];},
    login:options=>options.success({code:'test-code'}),
    request:options=>{if(options.url.endsWith('/login'))options.success({statusCode:200,data:{token:String(++logins).repeat(64)}});else pending.push(options);},
  }};
  vm.runInNewContext(fs.readFileSync('utils/serverMarket.js','utf8'),context);
  const reply=(path,data,statusCode=200)=>{const clean=value=>{const u=new URL(value,'https://market.example.invalid');u.searchParams.delete('limit');u.searchParams.delete('compact');if(u.searchParams.get('sort')==='performance')u.searchParams.delete('sort');return u.pathname.replace('/api/','/')+u.search;};const index=pending.findIndex(item=>clean(item.url)===clean(path));assert.ok(index>=0,'missing request '+path);pending.splice(index,1)[0].success({statusCode,data});};
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  return {market:context.module.exports,wx:context.wx,pending,snapshot,reply,settle,logins:()=>logins};
}
test('withdrawal errors retain only a positive safe numeric amount hint',async()=>{
 for(const hint of [5000,'5000',0,-1,1.5,Number.MAX_SAFE_INTEGER+1,null]){
  const f=fixture(),work=f.market.requestWithdrawal(10000,'source-key',1500),rejected=assert.rejects(work,error=>{assert.equal(error.code,'WITHDRAWAL_SOURCE_LIMIT');assert.equal(error.status,409);assert.equal(error.maxAmountMinor,hint===5000?5000:undefined);return true;});await f.settle();f.reply('/withdrawals',{error:'来源数量超出本次安全核查范围',code:'WITHDRAWAL_SOURCE_LIMIT',maxAmountMinor:hint},409);await rejected;
 }
});
test('concurrent good reads share work and replace catalog cards in place',async()=>{
 const f=fixture(),catalog=f.market.loadCategory('怪物');await f.settle();f.reply('/goods?category='+encodeURIComponent('怪物'),[{id:'a',category:'怪物',stock:1,listingStatus:'on-sale'},{id:'b',category:'怪物',stock:1,listingStatus:'on-sale'}]);await catalog;
 const a=f.market.loadGood('a'),b=f.market.loadGood('a');await f.settle();assert.equal(f.pending.length,1);f.reply('/goods/a',{id:'a',category:'怪物',stock:1,listingStatus:'on-sale',desc:'details'});await Promise.all([a,b]);assert.deepEqual(Array.from(f.market.getGoods(),g=>g.id),['a','b']);
 const foreign=f.market.loadGood('other');await f.settle();f.reply('/goods/other',{id:'other',category:'其他',stock:1,listingStatus:'on-sale'});await foreign;assert.equal(f.market.getGoods().length,2);assert.equal(f.market.getCurrentGoods('other').id,'other');assert.equal(f.market.getListingById('other').id,'other');
});

test('hidden snapshot clears cached goods and own listings while retaining existing orders',async()=>{
 const f=fixture(),initial=f.market.refresh({includeCatalog:false});await f.settle();f.reply('/snapshot?light=1',{...f.snapshot,light:false,listings:[{id:'old',sellerId:'test-user',stock:1,listingStatus:'on-sale'}],orders:[{id:'existing-order'}],withdrawals:[]});await initial;
 const detail=f.market.loadGood('old');await f.settle();f.reply('/goods/old',{id:'old',sellerId:'test-user',stock:1,listingStatus:'on-sale'});await detail;assert.equal(f.market.getCurrentGoods('old').id,'old');
 const oldCatalog=f.market.loadCategory('怪物'),hidden=f.market.refresh({includeCatalog:false});await f.settle();f.reply('/snapshot?light=1',{...f.snapshot,light:true,goodsHidden:true,listings:[],orders:[]});await hidden;
 f.reply('/goods?category='+encodeURIComponent('怪物'),[{id:'late',stock:1,listingStatus:'on-sale'}]);await oldCatalog;
 assert.equal(f.market.getCurrentGoods('old'),undefined);assert.equal(f.market.getListingById('old'),undefined);assert.equal(f.market.getGoods().length,0);assert.ok(f.market.getOrders().some(o=>o.id==='existing-order'));
});
test('good responses started before authentication expiry cannot restore cleared data',async()=>{
 const f=fixture(),detail=f.market.loadGood('old'),auth=f.market.loadInboxSummary(),rejected=assert.rejects(auth);await f.settle();f.reply('/inbox-summary',{error:'expired'},401);await f.settle();f.reply('/inbox-summary',{error:'private'},401);await rejected;f.reply('/goods/old',{id:'old',stock:1,listingStatus:'on-sale'});assert.equal(await detail,null);assert.equal(f.market.getCurrentGoods('old'),undefined);assert.equal(f.market.getGoods().length,0);
});
test('explicit login waits for a snapshot belonging to its new session',async()=>{
 const f=fixture(),old=f.market.refresh({includeCatalog:false});await f.settle();let signedIn=false;
 const login=f.market.loginForExistingOrders().then(()=>{signedIn=true;});await f.settle();f.reply('/snapshot?light=1',{...f.snapshot,profile:{userId:'old'}});await f.settle();assert.equal(signedIn,false);
 f.reply('/snapshot?light=1',{...f.snapshot,profile:{userId:'new'}});await Promise.all([old,login]);assert.equal(f.market.getProfile().userId,'new');
});
test('authoritative order refresh reloads the previously loaded range with server cursors',async()=>{
 const f=fixture(),work=f.market.loadMyOrders('buyer','all',true,100);await f.settle();
 f.reply('/my/orders?role=buyer&status=all',{items:Array.from({length:50},(_,i)=>({id:String(i)})),nextCursor:'older'});await f.settle();
 assert.equal(f.pending.length,1);assert.ok(f.pending[0].url.includes('cursor=older'));
 f.reply('/my/orders?role=buyer&status=all&cursor=older',{items:[{id:'50'}],nextCursor:null});assert.equal((await work).length,51);
});
test('stored session refresh loads snapshot and catalog without implicit WeChat login',async()=>{
 const f=fixture(),work=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[{id:'a'}]);await work;assert.equal(f.market.getGoods()[0].id,'a');assert.equal(f.logins(),0);
});

test('restored account requires explicit confirmation and never resurrects the closed session',async()=>{
 const f=fixture(),work=f.market.loadInboxSummary();const rejected=assert.rejects(work);await f.settle();f.reply('/inbox-summary',{error:'closed',code:'ACCOUNT_CLOSED'},403);await rejected;assert.equal(f.market.isClosed(),true);assert.equal(f.market.hasSession(),false);
 await f.market.refresh({includeCatalog:false});assert.equal(f.logins(),0);assert.equal(f.pending.length,0);
 const version=require('../shared/legalPolicy').version,retry=f.market.confirmLegal({serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:version,privacyVersion:version});await f.settle();f.reply('/snapshot?light=1',f.snapshot);await retry;assert.equal(f.market.isClosed(),false);assert.equal(f.market.getProfile().userId,'test-user');assert.equal(f.logins(),1);
});

test('purchase cancellation restrictions retain their code and show one modal instead of a short toast',async()=>{
 const f=fixture();let modal,toast=false;f.wx.showModal=o=>{modal=o;};f.wx.showToast=()=>{toast=true;};
 const work=f.market.checkoutGood('good','test-key',100);const rejected=assert.rejects(work,e=>{assert.equal(e.code,'PURCHASE_CANCEL_LIMIT');f.market.errorToast(e);f.market.errorToast(e);return true;});await f.settle();
 f.reply('/checkout',{error:'连续取消过多，请30分钟后再购买',code:'PURCHASE_CANCEL_LIMIT'},429);await rejected;
 assert.equal(modal.title,'暂时无法购买');assert.match(modal.content,/连续取消/);assert.equal(toast,false);
});
test('a late refresh cannot replace a newer category selection',async()=>{
  const f=fixture(),work=f.market.refresh();await f.settle();const selected=f.market.loadCategory('其他');await f.settle();f.reply('/goods?category='+encodeURIComponent('其他'),[{id:'other'}]);await selected;
  f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[{id:'old'}]);await work;assert.equal(f.market.getGoods()[0].id,'other');
});
test('refresh preserves the current server category filter',async()=>{
  const f=fixture(),selected=f.market.loadCategory('怪物');await f.settle();f.reply('/goods?category='+encodeURIComponent('怪物'),[{id:'monster'}]);await selected;
  const work=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods?category='+encodeURIComponent('怪物'),[{id:'new-monster'}]);await work;assert.equal(f.market.getGoods()[0].id,'new-monster');
});
test('parallel expired reads clear identity and retry anonymously without prompting WeChat login',async()=>{
 const f=fixture(),work=f.market.refresh(),rejected=assert.rejects(work,{status:401});await f.settle();f.reply('/snapshot?light=1',{error:'expired'},401);await f.settle();f.reply('/goods',{error:'expired'},401);await f.settle();assert.equal(f.logins(),0);assert.ok(f.pending.every(r=>!r.header.Authorization));f.reply('/snapshot?light=1',{error:'private'},401);f.reply('/goods',[{id:'public'}]);await rejected;assert.equal(f.market.getProfile(),null);assert.equal(f.market.hasSession(),false);
});

test('write requests are not automatically replayed after authentication failure',async()=>{
  const f=fixture();const work=f.market.addListing({name:'test'},'same-idempotency-key');const rejected=assert.rejects(work,{status:401});await f.settle();
  f.reply('/goods',{error:'expired'},401);await rejected;assert.equal(f.logins(),0);assert.equal(f.pending.length,0);
});
test('read authentication recovery stops after one retry',async()=>{
  const f=fixture();const work=f.market.loadCategory('怪物');const rejected=assert.rejects(work,{status:401});await f.settle();
  const path='/goods?category='+encodeURIComponent('怪物');f.reply(path,{error:'expired'},401);await f.settle();f.reply(path,{error:'still expired'},401);await rejected;assert.equal(f.logins(),0);assert.equal(f.pending.length,0);
});

test('WeChat client success cannot confirm payment without server query',async()=>{
 const f=fixture();f.wx.requestPayment=options=>options.success({});
 const work=f.market.payOrder('cash-order','WECHAT');await f.settle();
 f.reply('/orders/cash-order/wechat/prepay',{ok:true,payment:{timeStamp:'123',nonceStr:'nonce',package:'prepay_id=test',signType:'RSA',paySign:'test'}});await f.settle();
 f.reply('/orders/cash-order/wechat/sync',{ok:false,reason:'pending'});await f.settle();
 f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[]);const result=await work;assert.equal(result.ok,false);assert.equal(result.reason,'pending');
});

test('cancelled payment UI still queries server and accepts a genuine server-confirmed payment',async()=>{
 const f=fixture();f.wx.requestPayment=options=>options.fail({errMsg:'requestPayment:fail cancel'});
 const work=f.market.payOrder('cash-order','WECHAT');await f.settle();
 f.reply('/orders/cash-order/wechat/prepay',{ok:true,payment:{}});await f.settle();
 f.reply('/orders/cash-order/wechat/sync',{ok:true});await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[]);
 assert.equal((await work).ok,true);
});


test('short navigation cache skips redundant reads but an explicit refresh remains fresh',async()=>{
 const f=fixture(),first=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',{...f.snapshot,light:true,listings:[],orders:[],withdrawals:[]});f.reply('/goods',[]);await first;
 await f.market.refresh({maxAge:5000});assert.equal(f.pending.length,0);
 const fresh=f.market.refresh();await f.settle();assert.equal(f.pending.length,2);f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[]);await fresh;
});


test('closed account response clears local identity and opens the closed-account page',async()=>{
 const f=fixture();let route;f.wx.reLaunch=o=>route=o.url;const first=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[{id:'cached'}]);await first;
 const next=f.market.refresh(),failure=assert.rejects(next,{status:403});await f.settle();f.reply('/snapshot?light=1',{error:'该账号已注销',code:'ACCOUNT_CLOSED'},403);f.reply('/goods',[]);await failure;assert.equal(f.market.getProfile(),null);assert.equal(f.market.getGoods().length,0);assert.equal(f.market.isClosed(),true);assert.equal(route,'/pages/profile/closed');
});


test('snapshot-only page refresh does not fetch the catalog',async()=>{
 const f=fixture(),work=f.market.refresh({includeCatalog:false});await f.settle();assert.equal(f.pending.length,1);assert.ok(f.pending[0].url.endsWith('/snapshot?light=1'));f.reply('/snapshot?light=1',f.snapshot);await work;
});
test('a catalog reader joining snapshot-only work still fetches the catalog once',async()=>{
 const f=fixture(),a=f.market.refresh({includeCatalog:false});await f.settle();const b=f.market.refresh();await f.settle();assert.equal(f.pending.length,2);const goods=f.pending.find(p=>p.url.includes('/goods'));assert.ok(goods.url.includes('limit=20'));assert.ok(goods.url.includes('compact=1'));f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[{id:'visible'}]);await Promise.all([a,b]);assert.equal(f.market.getGoods()[0].id,'visible');
});
test('successful order writes refresh private snapshot then invalidate a short-lived catalog',async()=>{
 const f=fixture(),first=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',[]);await first;
 const work=f.market.cancelOrder('test-order');await f.settle();f.reply('/orders/test-order/cancel',true);await f.settle();assert.equal(f.pending.length,1);f.reply('/snapshot?light=1',f.snapshot);await work;
 const home=f.market.refresh({maxAge:5000});await f.settle();assert.equal(f.pending.length,1);f.reply('/goods',[]);await home;
});

test('catalog pagination keeps the server cursor after a detail view replaces a card',async()=>{
 const f=fixture(),first=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',Array.from({length:20},(_,i)=>({id:'g'+i,catalogCursor:'cursor-'+i})));await first;
 const detail=f.market.loadGood('g19');await f.settle();f.reply('/goods/g19',{id:'g19',desc:'full details',stock:1,listingStatus:'on-sale'});await detail;
 const more=f.market.loadMoreGoods();await f.settle();assert.ok(f.pending[0].url.includes('cursor=cursor-19'));f.reply('/goods?cursor=cursor-19',[{id:'g20',catalogCursor:'cursor-20'}]);await more;assert.equal(f.market.getGoods().length,21);
});

test('a late old-page response cannot append cards to a newer category',async()=>{
 const f=fixture(),first=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);f.reply('/goods',Array.from({length:20},(_,i)=>({id:'g'+i,catalogCursor:'cursor-'+i})));await first;
 const more=f.market.loadMoreGoods();await f.settle();const selected=f.market.loadCategory('其他');await f.settle();f.reply('/goods?category='+encodeURIComponent('其他'),[{id:'new'}]);await selected;f.reply('/goods?cursor=cursor-19',[{id:'old'}]);await more;assert.equal(f.market.getGoods().length,1);assert.equal(f.market.getGoods()[0].id,'new');
});

test('expired private snapshot requires explicit login while public catalog remains recoverable',async()=>{
 const f=fixture(),work=f.market.refresh(),rejected=assert.rejects(work,{status:401});await f.settle();f.reply('/goods',[{id:'before-auth'}]);f.reply('/snapshot?light=1',{error:'expired'},401);await f.settle();f.reply('/snapshot?light=1',{error:'private'},401);await rejected;
 const guest=f.market.refresh();await f.settle();f.reply('/goods',[{id:'public'}]);await guest;assert.equal(f.market.getGoods()[0].id,'public');assert.equal(f.market.getProfile(),null);assert.equal(f.logins(),0);
});

test('catalog authentication expiry cannot retain a prior private snapshot',async()=>{
 const f=fixture(),work=f.market.refresh();await f.settle();f.reply('/snapshot?light=1',f.snapshot);await f.settle();f.reply('/goods',{error:'expired'},401);await f.settle();f.reply('/goods',[{id:'retried'}]);await f.settle();f.reply('/goods',[{id:'public'}]);await work;assert.equal(f.market.getGoods()[0].id,'public');assert.equal(f.market.getProfile(),null);assert.equal(f.logins(),0);
});

test('guest browsing never creates identity or reads private snapshot',async()=>{const f=fixture({guest:true}),work=f.market.refresh();await f.settle();assert.equal(f.pending.length,1);assert.ok(f.pending[0].url.includes('/goods?'));assert.equal(f.pending[0].header.Authorization,undefined);f.reply('/goods',[]);await work;assert.equal(f.logins(),0);assert.equal(f.market.getProfile(),null);});
