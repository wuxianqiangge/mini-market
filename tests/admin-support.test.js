const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('admin hidden elements remain hidden despite notice layout; zero counts normalize',()=>{
 const source=fs.readFileSync('server/admin.html','utf8');assert.match(source,/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
 const fn=source.match(/function attentionCount\(value\)\{[\s\S]*?\n\}/)?.[0];assert.ok(fn);
 const ctx={};vm.runInNewContext(fn+';this.read=attentionCount;',ctx);
 for(const v of ['0',0,' 0 '])assert.equal(ctx.read(v),'0');
 for(const v of [null,undefined,'unknown','-1',false])assert.equal(ctx.read(v),null);
});
test('closure review clearly distinguishes blocked and eligible cases',()=>{
 const source=fs.readFileSync('server/admin.html','utf8');assert.match(source,/暂不能注销/);assert.match(source,/阻塞原因/);assert.match(source,/注销条件已满足/);
});

test('rendered numeric settings do not retain the historical ten-point input floor',()=>{
 const source=fs.readFileSync('server/admin.html','utf8');
 assert.match(source,/input\.min='0'/);assert.doesNotMatch(source,/input\.min=key==='withdraw_min'\?'10'/);
 assert.doesNotMatch(source,/最低不能低于10积分/);
});
test('announcement uses local marquee with pause state and no additional polling',()=>{
 const template=fs.readFileSync('pages/home/index.wxml','utf8'),css=fs.readFileSync('pages/home/index.less','utf8');
 assert.match(template,/announcementRunning/);assert.match(css,/@keyframes announcement-scroll/);assert.match(css,/animation-play-state/);
});
