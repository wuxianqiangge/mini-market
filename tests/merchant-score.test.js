const test=require('node:test'),assert=require('node:assert/strict');
test('ranking smooths sparse scores, keeps neutral 7150, and uses bounded exact integers',async()=>{
 const {merchantScore}=await import('../server/src/merchantScore.js');const empty={reviewSum:'0',reviewCount:'0',shipMs:'0',shipCount:'0'},weights={ratingWeight:70,speedWeight:30};
 assert.equal(merchantScore(empty,weights),7150);
 assert.ok(merchantScore({...empty,reviewCount:'1'},weights)<7150);
 assert.equal(merchantScore(empty,{ratingWeight:100,speedWeight:0}),7000);
 assert.equal(merchantScore(empty,{ratingWeight:0,speedWeight:100}),7500);
 assert.throws(()=>merchantScore(empty,{ratingWeight:70,speedWeight:40}));
 assert.ok(merchantScore({...empty,shipCount:'1',shipMs:'90071992547409930000'},weights)>=0);
 assert.ok(merchantScore({reviewSum:'45035996273704965',reviewCount:'9007199254740993',shipMs:'1',shipCount:'1'},weights)<=10000);
});
