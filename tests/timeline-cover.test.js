const test=require('node:test'),assert=require('node:assert/strict');
test('friend shares use native current-page screenshot instead of fixed artwork',()=>{
 const share=require('../utils/publicSharing').friendShare();assert.equal(share.imageUrl,undefined);assert.equal(share.path,'/pages/home/index');
});
test('timeline cover model whitelists public data and drops private fields',()=>{
 const {coverModel}=require('../utils/timelineCover');const model=coverModel('pages/commissions/detail',{c:{id:'c',title:'找怪物',typeLabel:'怪物悬赏',moderation:'visible',description:'公开需求',budgetText:'10元',statusLabel:'悬赏中',response:{note:'私密报价'},orders:[{id:'私密订单'}]},balance:999,token:'秘密'});
 assert.match(JSON.stringify(model),/公开需求/);assert.doesNotMatch(JSON.stringify(model),/私密|秘密|999/);
 assert.equal(coverModel('pages/commissions/detail',{c:{moderation:'hidden',title:'隐藏内容'}}),null);
});
test('cover drawing wraps long public copy within the available width',()=>{
 const {drawCover,coverModel}=require('../utils/timelineCover');const written=[];const ctx={fillRect(){},beginPath(){},moveTo(){},lineTo(){},quadraticCurveTo(){},closePath(){},fill(){},measureText:s=>({width:[...s].length*25}),fillText:(s,x,y)=>written.push({s,x,y})};
 drawCover(ctx,coverModel('pages/commissions/detail',{c:{title:'很长的标题'.repeat(20),description:'很长的说明'.repeat(200),moderation:'visible',typeLabel:'其他悬赏',budgetText:'面议'}}));assert.ok(written.length>5);assert.ok(written.every(v=>v.y<=580));assert.ok(written.filter(v=>v.x===56).every(v=>[...v.s].length<=20));
});
test('late cover export cannot be reused after content changes, and hidden work can restart',async t=>{
 const cover=require('../utils/timelineCover');let exported;const ctx={fillRect(){},beginPath(){},moveTo(){},lineTo(){},quadraticCurveTo(){},closePath(){},fill(){},measureText:s=>({width:s.length*20}),fillText(){}};
 const canvas={getContext:()=>ctx},page={data:{c:{title:'第一条',moderation:'visible'}},_timelineVisible:true};
 global.wx={createSelectorQuery:()=>({in(){return this;},select(){return this;},fields(){return this;},exec(cb){cb([{node:canvas}]);}}),canvasToTempFilePath:o=>{exported=o;}};t.after(()=>{delete global.wx;});
 const first=cover.prepare(page,'pages/commissions/detail');await new Promise(r=>setImmediate(r));page.data.c.title='第二条';exported.success({tempFilePath:'old.jpg'});await first;assert.equal(cover.imageFor(page,'pages/commissions/detail'),'/static/home/card0.png');
 const next=cover.prepare(page,'pages/commissions/detail');await new Promise(r=>setImmediate(r));cover.invalidate(page);exported.success({tempFilePath:'hidden.jpg'});await next;assert.equal(page._timelineCover,null);
 const restarted=cover.prepare(page,'pages/commissions/detail');await new Promise(r=>setImmediate(r));exported.success({tempFilePath:'fresh.jpg'});await restarted;assert.equal(cover.imageFor(page,'pages/commissions/detail'),'fresh.jpg');
});
test('home category, sorting and pagination updates prepare a cover for the new public view',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');let p,prepared=0;
 const market={isServer:true,loadCategory:async()=>{},loadMoreGoods:async()=>{},getGoods:()=>[{name:'新商品',category:'其他',stock:1}]};
 vm.runInNewContext(fs.readFileSync('pages/home/index.js','utf8'),{Page:d=>p=d,require:s=>s.endsWith('/market')?market:s.endsWith('/marketAccess')?{}:s.endsWith('/homeSharing')?(_r,d)=>d:s.endsWith('/serverPage')?d=>d:s.endsWith('/customNavigation')?()=>({}):{}});
 p={...p,data:{...p.data},setData(v){Object.assign(this.data,v);},prepareTimelineCover(){prepared++;}};
 await p.chooseCategory({currentTarget:{dataset:{name:'其他'}}});await p.chooseSort({currentTarget:{dataset:{sort:'latest'}}});await p.onReachBottom();assert.equal(prepared,3);
});
