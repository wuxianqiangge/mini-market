const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('client review length matches Unicode server rule',()=>{
 const {reviewTextLength}=require('../utils/reviewText');assert.equal(reviewTextLength(' 😀'.repeat(50).trim()),99);assert.equal(reviewTextLength('😀'.repeat(50)),50);
});
test('merchant page keeps anonymous zero scores and protects asynchronous lifecycle',()=>{
 const p=fs.readFileSync('pages/merchant/index.wxml','utf8');assert.match(p,/averageScore !== null/);assert.doesNotMatch(p,/buyerId|orderId|rich-text/);
 const js=fs.readFileSync('pages/merchant/index.js','utf8');assert.match(js,/generation/);assert.doesNotMatch(js,/setInterval/);
 const orders=fs.readFileSync('pages/orders/index.js','utf8');assert.match(orders,/reviewScore:null/);assert.match(orders,/reviewScore===null/);
});
