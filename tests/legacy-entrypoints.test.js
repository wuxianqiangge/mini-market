const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function loadPage(file,market={}){
 let definition;const calls=[];
 const wx={showModal:args=>calls.push(['modal',args]),navigateTo:args=>calls.push(['navigate',args]),redirectTo:args=>calls.push(['redirect',args]),switchTab:args=>calls.push(['tab',args])};
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{Page:value=>{definition=value;},wx,require:path=>path.endsWith('/homeSharing')?require('../utils/homeSharing'):path.endsWith('/platformInfo')?require('../pages/setting/platformInfo'):market});
 definition.data={...definition.data};definition.setData=patch=>Object.assign(definition.data,patch);
 return {page:definition,calls};
}
test('legacy login uses actual market login and never persists a template token',async()=>{
 let refreshed=0;const {page,calls}=loadPage('pages/login/login.js',{isServer:true,hasSession:()=>true,hasAcceptedLegal:()=>true,refresh:async()=>{refreshed++;},getProfile:()=>({nickname:'玩家'})});
 await page.login();assert.equal(refreshed,1);assert.deepEqual(calls.map(item=>item[0]),['tab']);assert.equal(page.data.loading,false);
 assert.doesNotMatch(fs.readFileSync('pages/login/login.js','utf8'),/access_token|setStorageSync|postPasswordLogin|getSendMessage/);
});
test('login failure stays on the page and reports the actual failure',async()=>{
 const failure=new Error('连接失败');let reported;
 const {page,calls}=loadPage('pages/login/login.js',{isServer:true,hasSession:()=>false,restoreLogin:async()=>{throw failure;},errorToast:error=>{reported=error;}});
 await page.login();assert.equal(reported,failure);assert.equal(calls.length,0);assert.equal(page.data.loading,false);
});

test('legacy login offers registration only when WeChat identifies a genuinely new account',async()=>{
 const {page,calls}=loadPage('pages/login/login.js',{isServer:true,hasSession:()=>false,restoreLogin:async()=>{throw Object.assign(Error('new'),{code:'REGISTRATION_REQUIRED'});},errorToast:error=>{throw error;}});
 await page.login();assert.equal(calls[0][0],'redirect');assert.equal(calls[0][1].url,'/pages/profile/setup');assert.equal(page.data.loading,false);
});
test('SMS and old profile pages use real existing destinations without collecting template fields',()=>{
 const code=loadPage('pages/loginCode/loginCode.js');code.page.goToLogin();assert.equal(code.calls[0][1].url,'/pages/login/login');
 const info=loadPage('pages/my/info-edit/index.js');info.page.openProfile();assert.equal(info.calls[0][1].url,'/pages/profile/setup?mode=edit');
 assert.doesNotMatch(fs.readFileSync('pages/loginCode/loginCode.js','utf8'),/setInterval|request\(|setStorageSync/);
 assert.doesNotMatch(fs.readFileSync('pages/my/info-edit/index.js','utf8'),/request\(|personInfo|birth|address/);
});
test('rules expose concise cards, separate legal links and real contact',()=>{
 const {page,calls}=loadPage('pages/setting/index.js');page.onShow();
 const copy=JSON.stringify(page.data.sections);assert.match(copy,/不提供钱包充值/);assert.match(copy,/手续费当前为15%/);assert.match(copy,/微信转账或管理员手工处理/);assert.match(copy,/一次性授权/);assert.match(copy,/另行确认公开/);assert.equal(page.data.support,'');
 page.openLegal({currentTarget:{dataset:{kind:'service'}}});page.openLegal({currentTarget:{dataset:{kind:'privacy'}}});assert.deepEqual(calls.map(c=>c[1].url),['/pages/legal/index?kind=service','/pages/legal/index?kind=privacy']);
});

test('legacy analytics does not request or display fabricated statistics',()=>{
 const {page,calls}=loadPage('pages/dataCenter/index.js');page.onLoad();assert.deepEqual(calls,[]);
 assert.match(fs.readFileSync('pages/dataCenter/index.wxml','utf8'),/尚未开放/);
 assert.doesNotMatch(fs.readFileSync('pages/dataCenter/index.js','utf8'),/request|dataCenter\/member/);
});
