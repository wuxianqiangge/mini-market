const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('catalog cards combine category/date and seller/rating while retaining essential information',()=>{
 const xml=fs.readFileSync('pages/home/index.wxml','utf8');
 assert.match(xml,/<view class="good-meta">[\s\S]*?item\.category[\s\S]*?class="publish-time"[\s\S]*?item\.createdAtText[\s\S]*?<\/view>/);
 assert.match(xml,/<view class="seller-line">[\s\S]*?class="seller-name"[\s\S]*?class="seller-metrics"[\s\S]*?item\.averageScore/);
 for(const key of ['name','category','createdAtText','seller','averageScore','reviewCount','price','stock'])assert.ok(xml.includes('item.'+key),key);
 assert.doesNotMatch(xml,/class="publish-time">发布于|剩余数量/);
 assert.match(xml,/item\.averageScore !== null && item\.averageScore !== undefined/);
 assert.match(xml,/item\.reviewCount>0/);assert.match(xml,/item\.reviewCount>999/);
});
test('card layout has compact spacing, bounded names and a single-line price/stock footer',()=>{
 const css=fs.readFileSync('pages/home/index.less','utf8');
 assert.match(css,/\.good-info\s*\{[^}]*padding:\s*14rpx 16rpx 16rpx/s);
 assert.match(css,/\.good-meta\s*\{[^}]*display:\s*flex/s);
 assert.match(css,/\.seller-name\s*\{[^}]*min-width:\s*0[^}]*text-overflow:\s*ellipsis/s);
 assert.match(css,/\.seller-metrics\s*\{[^}]*flex-shrink:\s*0/s);
 assert.match(css,/\.good-bottom\s*\{[^}]*flex-wrap:\s*nowrap/s);
});
