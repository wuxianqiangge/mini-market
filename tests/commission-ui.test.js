const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('commission HTTP routes use distinct public, authenticated and admin boundaries',()=>{
 const src=fs.readFileSync('server/src/server.js','utf8');
 assert.match(src,/from '\.\/commissions\.js'/);assert.match(src,/commissions\.claim\(user/);assert.match(src,/commissions\.saveSettings/);assert.match(src,/commissions\.checkout\(user/);
});
test('all bounty pages exist, contain no upload controls and retain existing share wrapper',()=>{
 const app=JSON.parse(fs.readFileSync('app.json','utf8'));assert.ok(app.subpackages.some(s=>s.root==='pages/commissions'));
 for(const name of ['hall','publish','detail','mine']){
  for(const ext of ['js','json','wxml','wxss'])assert.ok(fs.existsSync('pages/commissions/'+name+'.'+ext));
  const js=fs.readFileSync('pages/commissions/'+name+'.js','utf8'),xml=fs.readFileSync('pages/commissions/'+name+'.wxml','utf8');assert.match(js,/homeSharing/);assert.doesNotMatch(xml,/chooseImage|chooseMedia|上传图片|choosePhoto/);
 }
});
test('all categories use real goods checkout, while system cards are visibly distinguished',()=>{
 assert.match(fs.readFileSync('pages/goods/index.js','utf8'),/commission.*checkout|checkout.*commission/i);
 const xml=fs.readFileSync('pages/chat/index.wxml','utf8');assert.match(xml,/commission_system/);assert.match(xml,/系统提醒/);
 const source=fs.readFileSync('server/src/messaging.js','utf8');assert.match(source,/commission_system/);
});
test('home, my and empty search have commission entry points',()=>{
 for(const file of ['pages/home/index.wxml','pages/my/index.js','pages/search/index.wxml'])assert.match(fs.readFileSync(file,'utf8'),/委托|悬赏/);
});
test('home uses two compact rows with bounty under selling and category/sort in one toolbar',()=>{
 const xml=fs.readFileSync('pages/home/index.wxml','utf8'),css=fs.readFileSync('pages/home/index.less','utf8');
 assert.match(xml,/class="bounty-shortcut"[^>]*bindtap="openCommissions"/);
 assert.match(xml,/<view class="section-head">[\s\S]*?class="sell-link"[\s\S]*?class="catalog-toolbar"[\s\S]*?class="bounty-shortcut"/);
 assert.ok(xml.indexOf('class="bounty-shortcut"')>xml.indexOf('class="section-head"'));
 assert.ok(xml.indexOf('class="categories"')>xml.indexOf('class="catalog-toolbar"'));
 assert.ok(xml.indexOf('class="sort-controls"')>xml.indexOf('class="catalog-toolbar"'));
 assert.ok(xml.indexOf('class="bounty-shortcut"')>xml.indexOf('class="sort-controls"'));
 assert.ok(xml.indexOf('class="bounty-shortcut"')<xml.indexOf('class="goods-grid"'));
 assert.equal((xml.match(/class="bounty-shortcut"/g)||[]).length,1);
 assert.doesNotMatch(xml,/找怪物、找陪陪，或者发布其他游戏需求/);
 assert.match(fs.readFileSync('utils/commissionHall.wxml','utf8'),/找怪物、找陪陪，或者发布其他游戏需求/);
 assert.doesNotMatch(xml,/THE MARKET|class="ranking-note"|class="section-actions"/);
 assert.match(css,/\.catalog-toolbar\s*\{[^}]*display:\s*flex/s);assert.match(css,/\.catalog-filters\s*\{[^}]*min-width:\s*0/s);
 assert.match(css,/\.categories\s*\{[^}]*min-width:\s*0/s);
});
test('homepage hero has reduced padding, heading gap and search height',()=>{
 const css=fs.readFileSync('pages/home/index.less','utf8');
 assert.match(css,/\.hero\s*\{[^}]*padding:\s*24rpx 26rpx 18rpx/s);
 assert.match(css,/\.headline\s*\{[^}]*margin-top:\s*16rpx[^}]*font-size:\s*38rpx/s);
 assert.match(css,/\.searchbox\s*\{[^}]*height:\s*70rpx/s);
});
test('admin has persistent commission quota, hour cap and moderation controls',()=>{
 const source=fs.readFileSync('server/admin.html','utf8');for(const id of ['section-commissions','commissionMaxActive','commissionMaxHours','commissionRows','commissionModeration'])assert.ok(source.includes('id="'+id+'"'),id);
 assert.match(source,/api\('\/commission-settings'/);assert.match(source,/commissionReadVersion/);assert.match(source,/textContent/);
});
