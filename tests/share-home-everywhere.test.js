const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const app=JSON.parse(fs.readFileSync('app.json','utf8'));
const routes=[...app.pages,...app.subpackages.flatMap(s=>s.pages.map(p=>s.root+'/'+p))];
function wrap(route,definition={}){return require('../utils/homeSharing')(route,definition);}
test('all registered pages explicitly use the uniform homepage sharing wrapper',()=>{
 for(const route of routes)assert.ok(fs.readFileSync(route+'.js','utf8').includes("homeSharing')('"+route+"',"),route);
});
test('all routes share a fixed homepage payload independent of private data',()=>{
 for(const route of routes){
  const p=wrap(route,{data:{token:'secret',balance:999,good:{id:'private-good'},orders:[{id:'private-order'}]}});
  const r=p.onShareAppMessage({target:{dataset:{id:'private'}}});
  assert.deepEqual(r,{title:'开源集市',path:'/pages/home/index'});
  assert.equal(typeof r.then,'undefined');
 }
});
test('home and public bounty pages have Moments; private pages cannot leak resource callbacks',()=>{
 for(const route of routes){const p=wrap(route,{onShareTimeline(){return {query:'token=secret'};}});
  if(['pages/home/index','pages/bounty/index'].includes(route))assert.deepEqual(p.onShareTimeline(),{title:'开源集市',query:'',imageUrl:'/static/home/card0.png'});
  else if(route==='pages/commissions/detail')assert.equal(typeof p.onShareTimeline,'function');
  else assert.equal(p.onShareTimeline,undefined,route);
 }
});
test('menus precede async loading and preserve lifecycle arguments and return values',async t=>{
 const calls=[];let finish;global.wx={showShareMenu:o=>calls.push(['show',o.menus]),hideShareMenu:o=>calls.push(['hide',o.menus])};t.after(()=>{delete global.wx;});
 const pending=new Promise(resolve=>{finish=resolve;}),argument={id:'private'};
 const p=wrap('pages/orders/index',{onLoad(o){calls.push(['load',o]);return pending;},onShow(){return 123;}});
 assert.equal(p.onLoad(argument),pending);assert.deepEqual(calls.slice(0,2),[['show',['shareAppMessage']],['hide',['shareTimeline']]]);
 assert.equal(calls[2][1],argument);assert.equal(p.onShow(),123);finish();await pending;
});
test('going home requires an explicit click and never writes account state',t=>{
 let navigation,toasts=[];global.wx={switchTab:o=>{navigation=o;},showToast:o=>toasts.push(o)};t.after(()=>{delete global.wx;});
 const p=wrap('pages/points/index');p.onLoad();p.onShow();assert.equal(navigation,undefined);
 p.goHomeToShare();assert.equal(navigation.url,'/pages/home/index');assert.equal(toasts.length,0);navigation.success();assert.match(toasts[0].title,/朋友圈/);
});
test('shared footer is included outside home and stays inside chat scroll content',()=>{
 for(const route of routes)assert.equal(fs.readFileSync(route+'.wxml','utf8').includes('homeShareEntry.wxml'),route!=='pages/home/index',route);
 const chat=fs.readFileSync('pages/chat/index.wxml','utf8');assert.ok(chat.indexOf('homeShareEntry.wxml')<chat.indexOf('</scroll-view>'));
 assert.match(fs.readFileSync('utils/homeShareEntry.wxml','utf8'),/bindtap="goHomeToShare"/);
});
test('wrapper retains data/other methods without mutating the incoming definition',()=>{
 const original={data:{draft:'keep'},onHide(){return 'hidden';},onShareTimeline(){return 'old';}};const p=wrap('pages/release/index',original);
 assert.equal(p.onHide(),'hidden');assert.equal(p.data,original.data);assert.equal(typeof original.onShareTimeline,'function');assert.equal(original.onShareAppMessage,undefined);
});
