const mockIdentity = require('./offline-identity.cjs');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const base='https://market.example.invalid';
function loadPage(file,fakeMarket={isServer:true}){
 let definition;
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{
  Page:p=>{definition=p;},
  require:spec=>spec.endsWith('/market')?fakeMarket:spec.endsWith('/serverPage')?(p=>p):spec.endsWith('/customNavigation')?(()=>({})):require(path.resolve(path.dirname(file),spec)),
 },{filename:file});
 return definition;
}
test('public pages register friend sharing while only home registers Moments',()=>{
 for(const file of ['pages/home/index.js','pages/goods/index.js','pages/merchant/index.js']){
  const p=loadPage(file);
  assert.equal(typeof p.onShareAppMessage,'function',file);
  assert.equal(typeof p.onShareTimeline,file==='pages/home/index.js'?'function':'undefined',file);
 }
});
test('home shares the public home path using a native current-page screenshot',()=>{
 const p=loadPage('pages/home/index.js');
 const friend=p.onShareAppMessage.call({data:{balance:999,token:'secret'}});
 assert.equal(friend.path,'/pages/home/index');
 assert.equal(friend.title,'开源集市');
 assert.equal(friend.imageUrl,undefined);
 assert.equal(typeof friend.then,'undefined');
 const timeline=p.onShareTimeline.call({data:{}});
 assert.equal(timeline.query,'');assert.equal(timeline.path,undefined);
 assert.ok(!JSON.stringify(friend).includes('secret'));
});
test('goods shares omit even loaded resource IDs, content and images',()=>{
 const p=loadPage('pages/goods/index.js');
 const good={id:'good-123',name:'办公\n商品',stock:2,listingStatus:'on-sale',image:base+'/images/'+mockIdentity.sampleId(4)+'.jpg',sellerId:'private-seller',desc:'not for sharing',price:1};
 const page={id:'wrong-route-id',data:{good,orders:[{id:'private-order'}],balance:99}};
 const friend=p.onShareAppMessage.call(page);
 assert.equal(friend.path,'/pages/home/index');
 assert.notEqual(friend.imageUrl,good.image);assert.equal(friend.title,'开源集市');
 assert.equal(p.onShareTimeline,undefined);
 assert.ok(!JSON.stringify(friend).includes('private'));
 assert.ok(!JSON.stringify(friend).includes('price'));
});
test('missing, sold-out, hidden and malformed goods never share stale product content',()=>{
 const p=loadPage('pages/goods/index.js');
 for(const good of [null,{id:'g',name:'hidden',stock:1,listingStatus:'hidden'},{id:'g',stock:0},{id:'g&token=secret',stock:1}]){
  const page={id:'stale-id',data:{good}};
  const friend=p.onShareAppMessage.call(page);
  assert.equal(friend.path,'/pages/home/index');assert.equal(friend.title,'开源集市');
  assert.equal(p.onShareTimeline,undefined);
 }
});
test('merchant sharing always opens home without carrying public profile fields',()=>{
 const p=loadPage('pages/merchant/index.js');
 const page={id:'stale-route',data:{profile:{id:'merchant-123',name:'藏家',avatarThumb:'/static/avatar1.png'},error:''}};
 assert.equal(p.onShareAppMessage.call(page).path,'/pages/home/index');
 assert.equal(p.onShareTimeline,undefined);
 assert.equal(p.onShareAppMessage.call(page).title,'开源集市');
 assert.equal(p.onShareAppMessage.call({data:{profile:null}}).path,'/pages/home/index');
});
test('share helper rejects local, foreign, credential-bearing covers and bounds titles',()=>{
 const {friendShare,timelineShare}=require('../utils/publicSharing');
 for(const image of ['wxfile://tmp/private.jpg','https://other.example/photo.jpg',base+'/images/g.jpg?token=secret','/pages/orders/index']){
  const payload=friendShare('goods',{id:'g',name:'x'.repeat(500),stock:1,image});
  assert.notEqual(payload.imageUrl,image);assert.ok([...payload.title].length<=80);
 }
 assert.equal(timelineShare('merchant',{id:'m',name:'merchant'}).query,'');
});
test('share menu setup is compatible with unavailable APIs and enables both native menus',()=>{
 const {showPublicShareMenu}=require('../utils/publicSharing');
 global.wx={};assert.doesNotThrow(showPublicShareMenu);
 let options;global.wx={showShareMenu:o=>{options=o;}};showPublicShareMenu();
 assert.deepEqual(options.menus,['shareAppMessage','shareTimeline']);
 assert.equal(options.withShareTicket,false);
 global.wx={showShareMenu:()=>{throw Error('unsupported');}};assert.doesNotThrow(showPublicShareMenu);
 delete global.wx;
});
test('public and private page registrations use the same uniform home sharing wrapper',()=>{
 for(const file of ['pages/home/index.js','pages/goods/index.js','pages/merchant/index.js'])assert.match(fs.readFileSync(file,'utf8'),/utils\/homeSharing/);
 for(const file of ['pages/orders/index.js','pages/chat/index.js','pages/message/index.js','pages/points/index.js']){
  assert.match(fs.readFileSync(file,'utf8'),/utils\/homeSharing/);
 }
});
test('real serverPage wrapper preserves synchronous sharing without network or private state',()=>{
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync('utils/serverPage.js','utf8'),{module,require:spec=>spec==='./marketConfig'?{mode:'server'}:{errorToast:e=>{throw e;},refresh:()=>{throw Error('share must not fetch');}}});
 const p=module.exports(loadPage('pages/goods/index.js'));
 p.data={good:{id:'g',name:'公开商品',stock:1},orders:[{id:'secret'}],balance:999};
 const friend=p.onShareAppMessage();
 assert.equal(friend.path,'/pages/home/index');assert.equal(p.onShareTimeline,undefined);
 assert.equal(typeof friend.then,'undefined');
});
test('Moments menu stays hidden on goods even with a valid public resource',()=>{
 const {publicSharing}=require('../utils/publicSharing');
 let shown,hidden;
 global.wx={showShareMenu:o=>{shown=o.menus;},hideShareMenu:o=>{hidden=o.menus;}};
 const p={...publicSharing('goods',function(){return this.data.good;}),data:{good:null}};
 p.enablePublicSharing();assert.deepEqual(shown,['shareAppMessage']);assert.deepEqual(hidden,['shareTimeline']);
 p.data.good={id:'g',stock:1,listingStatus:'on-sale'};hidden=null;p.enablePublicSharing();
 assert.deepEqual(shown,['shareAppMessage']);assert.deepEqual(hidden,['shareTimeline']);
 p.data.good.stock=0;p.enablePublicSharing();assert.deepEqual(hidden,['shareTimeline']);
 delete global.wx;
});
test('merchant loading, success and failure cannot reenable Moments',async()=>{
 let finish,menus=[];
 global.wx={showShareMenu:o=>menus.push(o.menus),hideShareMenu(){}};
 const p=loadPage('pages/merchant/index.js',{loadMerchant:()=>new Promise(resolve=>{finish=resolve;}),loadMerchantGoods:async()=>({items:[],nextCursor:null})});
 p.data={...p.data};p.setData=function(value){Object.assign(this.data,value);};p.id='merchant-123';p.generation=0;p.visible=true;
 p.enablePublicSharing();
 const loading=p.reload();assert.deepEqual(menus.at(-1),['shareAppMessage']);
 finish({id:p.id,name:'藏家',statsReady:false});await loading;
 assert.deepEqual(menus.at(-1),['shareAppMessage']);
 const next=p.reload();assert.deepEqual(menus.at(-1),['shareAppMessage']);finish(null);await next;
 assert.deepEqual(menus.at(-1),['shareAppMessage']);delete global.wx;
});
test('privacy invalidation hides Moments immediately even when refresh fails',async t=>{
 let menus,listener,rejectRefresh;
 global.wx={showShareMenu:o=>{menus=o.menus;},hideShareMenu(){}};t.after(()=>{delete global.wx;});
 const module={exports:{}},market={hasSession:()=>true,refresh:async()=>{},errorToast(){}};
 vm.runInNewContext(fs.readFileSync('utils/serverPage.js','utf8'),{module,getApp:()=>({eventBus:{on:(name,fn)=>{listener=fn;}}}),require:spec=>spec==='./marketConfig'?{mode:'server'}:market});
 const {publicSharing}=require('../utils/publicSharing');
 const page=module.exports({...publicSharing('goods',function(){return this.data.good;}),route:'pages/goods/index',data:{good:{id:'g',stock:1}},setData(value){Object.assign(this.data,value);}});
 await page.onShow();assert.deepEqual(menus,['shareAppMessage']);
 market.refresh=()=>new Promise((resolve,reject)=>{rejectRefresh=reject;});
 listener();assert.deepEqual(menus,['shareAppMessage']);
 rejectRefresh(Error('offline'));await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(menus,['shareAppMessage']);
});
