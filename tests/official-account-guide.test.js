const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const route='pages/official/index';
function fixture(wx={}, account={name:'示例服务号',originalId:'fixture_profile',qrImage:'/static/test-only/qr-placeholder.png'}){
 let p;
 vm.runInNewContext(fs.readFileSync(route+'.js','utf8'),{Page:d=>{p=d;},wx,require:spec=>spec.endsWith('officialAccount')?account:require(path.resolve('pages/official',spec))});
 p.data={...p.data};p.setData=patch=>Object.assign(p.data,patch);return p;
}
test('official guide is public, registered and linked from My',()=>{
 const app=JSON.parse(fs.readFileSync('app.json','utf8'));
 assert.ok(app.pages.includes(route));
 assert.match(fs.readFileSync('pages/my/index.js','utf8'),/官方服务号/);
 assert.match(fs.readFileSync('pages/my/index.js','utf8'),/\/pages\/official\/index/);
 const source=fs.readFileSync(route+'.js','utf8');
 assert.doesNotMatch(source,/serverPage|market|ensureLogin|setInterval|requestSubscribeMessage|wx\.request\s*\(/);
});
test('empty public config skips all QR, clipboard and profile actions',()=>{
 const fail=()=>assert.fail('unconfigured account must not open');
 const p=fixture({openOfficialAccountProfile:fail,previewImage:fail,setClipboardData:fail},{name:'',originalId:'',qrImage:''});
 assert.equal(p.data.configured,false);p.onLoad();p.openAccount();p.previewQr();p.copyName();
 assert.match(fs.readFileSync(route+'.wxml','utf8'),/暂未配置服务号/);
});
test('direct opening occurs only on click and targets the configured original ID',()=>{
 let called=0,options;
 const p=fixture({openOfficialAccountProfile:o=>{called++;options=o;}});
 p.onLoad();assert.equal(called,0);p.openAccount();
 assert.equal(called,1);assert.equal(options.username,'fixture_profile');
 options.success?.({});options.complete?.({});assert.equal(p.data.followed,undefined);
});
test('unavailable API opens the packaged QR without forcing registration or follow',()=>{
 let preview;const p=fixture({previewImage:o=>{preview=o;}});p.onLoad();p.openAccount();
 assert.equal(preview.current,'/static/test-only/qr-placeholder.png');
 assert.equal(preview.urls.length,1);assert.equal(p.data.followed,undefined);
});
test('native failure or synchronous exception offers QR/name fallback without claiming success',()=>{
 for(const throws of [false,true]){
  let options;const p=fixture({openOfficialAccountProfile:o=>{if(throws)throw Error('unsupported');options=o;}});
  p.onLoad();p.openAccount();if(!throws)options.fail({errMsg:'not permitted'});
  assert.match(p.data.openHint,/二维码|复制/);assert.equal(p.data.followed,undefined);
  assert.equal(p.opening,false);
 }
});
test('copy button copies the exact public account name',()=>{
 let options;const p=fixture({setClipboardData:o=>{options=o;}});p.copyName();
 assert.equal(options.data,'示例服务号');
});
test('native component failures preserve static fallback and load is not follow confirmation',()=>{
 const p=fixture();p.onNativeLoad({detail:{status:0}});assert.equal(p.data.nativeStatus,'available');assert.equal(p.data.followed,undefined);
 for(const status of [3,4,5]){p.onNativeLoad({detail:{status}});assert.equal(p.data.nativeStatus,'unavailable');}
 p.onNativeError({detail:{status:-2}});assert.equal(p.data.nativeStatus,'unavailable');
 const xml=fs.readFileSync(route+'.wxml','utf8');
 assert.equal((xml.match(/<official-account\b/g)||[]).length,1);
 assert.match(xml,/bindload="onNativeLoad"/);assert.match(xml,/binderror="onNativeError"/);
 assert.match(xml,/bindtap="copyName"/);assert.match(xml,/bindtap="previewQr"/);
 assert.doesNotMatch(xml,/已关注|永久提醒|自动关注/);
});
