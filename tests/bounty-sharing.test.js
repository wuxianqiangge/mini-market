const test=require('node:test'),assert=require('node:assert/strict');
const wrap=require('../utils/homeSharing');
test('bounty hall supports Moments with public metadata only',()=>{const p=wrap('pages/bounty/index',{});assert.equal(typeof p.onShareTimeline,'function');const r=p.onShareTimeline.call({data:{token:'secret'}});assert.equal(r.query,'');assert.ok(!JSON.stringify(r).includes('secret'));});
test('bounty detail Moments retains only its public ID and never private response data',()=>{const p=wrap('pages/commissions/detail',{onShareTimeline(){return {title:'委托悬赏',query:'id=public-id'};}});assert.equal(typeof p.onShareTimeline,'function');assert.equal(p.onShareTimeline().query,'id=public-id');});
