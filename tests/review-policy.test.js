const test=require('node:test'),assert=require('node:assert/strict');
test('integer zero is a valid chosen score; missing and fractional scores are rejected',async()=>{
 const {validateReview}=await import('../server/src/reviewPolicy.js');
 assert.deepEqual(validateReview({score:0,text:'  好  '}),{score:0,text:'好'});
 for(const score of [null,undefined,-1,6,1.5,'5'])assert.throws(()=>validateReview({score,text:''}));
});
test('review limits are Unicode code points, including emoji, and text remains plain text',async()=>{
 const {validateReview}=await import('../server/src/reviewPolicy.js');
 assert.equal(validateReview({score:5,text:'😀'.repeat(50)}).text.length,100);
 assert.throws(()=>validateReview({score:5,text:'😀'.repeat(51)}));
 assert.equal(validateReview({score:5,text:'<script>x</script>'}).text,'<script>x</script>');
 assert.equal(validateReview({score:5}).text,'');
});
