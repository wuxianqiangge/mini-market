const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('commission-only authorization helper is loaded from its own subpackage',()=>{
 const path=require('node:path'),root=path.resolve('pages/commissions')+path.sep;
 for(const file of ['publish','detail']){const source=fs.readFileSync('pages/commissions/'+file+'.js','utf8'),match=source.match(/require\('([^']+)'\)\.handlers\(api\)/);assert.ok(match,file);const resolved=require.resolve(path.resolve('pages/commissions',match[1]));assert.ok(resolved.startsWith(root),'authorization helper should not occupy main package: '+resolved);}
});
test('commission hall is a main-package bottom tab beside home, messages and my',()=>{
 const app=JSON.parse(fs.readFileSync('app.json','utf8'));assert.ok(app.pages.includes('pages/bounty/index'));
 assert.deepEqual(app.tabBar.list.map(t=>t.pagePath),['pages/home/index','pages/bounty/index','pages/message/index','pages/my/index']);assert.equal(app.tabBar.list[1].text,'委托悬赏');
});
test('custom bottom navigation retains unread messages and opens the bounty tab',()=>{
 let c,opened;vm.runInNewContext(fs.readFileSync('custom-tab-bar/index.js','utf8'),{getApp:()=>({globalData:{unreadNum:7},eventBus:{on(){},off(){}}}),getCurrentPages:()=>[{route:'pages/bounty/index'}],Component:d=>c=d,wx:{switchTab:r=>opened=r.url}});
 assert.ok(c.data.list.some(i=>i.value==='bounty'&&i.label==='委托悬赏'));const p={...c.methods,data:{...c.data},setData(v){Object.assign(this.data,v);}};c.lifetimes.ready.call(p);assert.equal(p.data.value,'bounty');assert.equal(p.data.unreadNum,7);p.handleChange({detail:{value:'bounty'}});assert.equal(opened,'/pages/bounty/index');assert.match(fs.readFileSync('custom-tab-bar/index.wxml','utf8'),/value="bounty"/);
});
test('main hall reuses shared UI and controller without importing a subpackage',()=>{
 const js=fs.readFileSync('pages/bounty/index.js','utf8'),xml=fs.readFileSync('pages/bounty/index.wxml','utf8');assert.match(js,/utils\/commissionHall/);assert.match(xml,/utils\/commissionHall\.wxml/);assert.doesNotMatch(js+fs.readFileSync('pages/bounty/index.wxss','utf8'),/commissions\//);
 assert.match(fs.readFileSync('pages/home/index.js','utf8'),/switchTab\(\{url:'\/pages\/bounty\/index'/);
});
