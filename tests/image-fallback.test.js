const test=require('node:test'),assert=require('node:assert/strict'),fallback=require('../utils/imageFallback');
test('broken thumbnail switches to original once and rejects arbitrary data paths',()=>{
 let updates=[];const page={data:{goods:[{listImage:'small.jpg',image:'full.jpg'}]},setData(patch){updates.push(patch);this.data.goods[0].listImage=patch['goods[0].listImage'];}};
 const event={currentTarget:{dataset:{field:'goods[0].listImage',original:'full.jpg'}}};fallback.call(page,event);assert.deepEqual(updates,[{'goods[0].listImage':'full.jpg'}]);fallback.call(page,event);assert.equal(updates.length,1);event.currentTarget.dataset.field='profile.phone';fallback.call(page,event);assert.equal(updates.length,1);
});
test('late thumbnail failures cannot restore redacted images or overwrite replacement rows',()=>{
 let calls=0;const page={data:{orders:[{listImage:'',image:''}]},setData(){calls++;}};const event={currentTarget:{dataset:{field:'orders[0].listImage',original:'old.jpg'}}};fallback.call(page,event);page.data.orders[0]={listImage:'new-small.jpg',image:'new.jpg'};fallback.call(page,event);assert.equal(calls,0);
});
