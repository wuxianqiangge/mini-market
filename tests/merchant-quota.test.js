const test=require('node:test');
const assert=require('node:assert/strict');
test('merchant settings validate quotas independently from financial zero semantics',async()=>{
 const {validateMerchantRules,validateMerchantPermission}=await import('../server/src/merchantRules.js');
 assert.equal(validateMerchantRules({initialLimit:0}).initialLimit,0);
 assert.throws(()=>validateMerchantRules({initialLimit:1001}));
 assert.throws(()=>validateMerchantRules({ratingWeight:70,speedWeight:40}));
 assert.equal(validateMerchantPermission({level:'initial',limit:0,expectedRevision:'0',reason:'人工调整'}).limit,0);
 assert.throws(()=>validateMerchantPermission({level:'intermediate',limit:1001,expectedRevision:'0',reason:'人工调整'}));
});
