const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('custom headers clear the actual capsule and survive missing platform APIs',()=>{
 const source=fs.readFileSync('utils/customNavigation.js','utf8');
 const run=wx=>{const c={module:{exports:{}},wx};vm.runInNewContext(source,c);return c.module.exports();};
 assert.equal(run({getWindowInfo:()=>({statusBarHeight:44,windowWidth:375}),getMenuButtonBoundingClientRect:()=>({bottom:88,left:278})}).safeTop,100);
 assert.equal(run({}).safeTop,76);
 assert.equal(run({getWindowInfo(){throw Error();},getSystemInfoSync(){throw Error();},getMenuButtonBoundingClientRect(){throw Error();}}).safeTop,76);
 for(const page of ['home','my','message','search']){
  assert.match(fs.readFileSync(`pages/${page}/index.js`,'utf8'),/customNavigation/);
  assert.match(fs.readFileSync(`pages/${page}/index.wxml`,'utf8'),/padding-top:\{\{safeTop\}\}px/);
 }
});
test('reading chat messages does not erase outstanding order notification badges',()=>{
 let app;const events=[];
 const source=fs.readFileSync('app.js','utf8').replace("import createBus from './utils/eventBus';",'const createBus=()=>({emit:(...args)=>capture(args)});');
 vm.runInNewContext(source,{App:v=>app=v,capture:v=>events.push(v)});
 app.setInbox({chatUnread:3,orderUnread:2,awaitingDelivery:1,awaitingReceipt:0});
 assert.equal(app.globalData.unreadNum,5);app.setUnreadNum(0);assert.equal(app.globalData.unreadNum,2);
 assert.ok(events.some(([name])=>name==='order-attention-change'));
});
test('order notification history is in Message rather than above unrelated orders',()=>{
 assert.doesNotMatch(fs.readFileSync('pages/orders/index.wxml','utf8'),/wx:for="\{\{alerts\}\}"/);
 assert.match(fs.readFileSync('pages/message/index.wxml','utf8'),/订单通知/);
 assert.match(fs.readFileSync('pages/profile/setup.wxml','utf8'),/open-type="getPhoneNumber"/);
});
