const test=require('node:test'),assert=require('node:assert/strict');const {subscribe}=require('../pages/commissions/subscriptions');
test('native authorization is synchronous and a declined subscription never reaches the server',async()=>{
 const p={live:true,generation:1};let prompts=0,saves=0;const api={currentUser:()=> 'u',key:()=> 'grant-123',subscribe:async()=>saves++};const work=subscribe(p,api,{requestSubscribeMessage:o=>{prompts++;o.success({tmpl:'reject'});}},'c','tmpl');assert.equal(prompts,1);await work;assert.equal(saves,0);
});
test('accepted permission whose save failed retries its original grant without another native authorization',async()=>{
 const p={live:true,generation:1};let prompts=0,saves=0;const keys=[];const api={currentUser:()=> 'u',key:()=> 'grant-123',subscribe:async(id,t,k)=>{keys.push(k);if(++saves===1)throw Error('offline');}};const wx={requestSubscribeMessage:o=>{prompts++;o.success({tmpl:'accept'});}};await assert.rejects(subscribe(p,api,wx,'c','tmpl'));assert.equal((await subscribe(p,api,wx,'c','tmpl')).accepted,true);assert.equal(prompts,1);assert.deepEqual(keys,['grant-123','grant-123']);
});
test('late native permission response cannot authorize another user or hidden page',async()=>{
 const p={live:true,generation:1};let finish,saves=0;const api={currentUser:()=> 'u',key:()=> 'grant-123',subscribe:async()=>saves++};const work=subscribe(p,api,{requestSubscribeMessage:o=>finish=o},'c','tmpl');p.live=false;finish.success({tmpl:'accept'});assert.equal((await work).stale,true);assert.equal(saves,0);
});
test('the enabled indicator changes only after the server saves the permission',async t=>{
 const {handlers}=require('../pages/commissions/subscriptions');let finish;
 const api={currentUser:()=> 'u',key:()=> 'grant-123',subscribe:()=>new Promise(r=>finish=r)};
 const oldWx=global.wx;global.wx={requestSubscribeMessage:o=>o.success({tmpl:'accept'}),showToast(){}};t.after(()=>{global.wx=oldWx;});
 const p={...handlers(api),live:true,generation:1,data:{c:{id:'c',reminder:{templateId:'tmpl',remaining:0}}},setData(v){Object.assign(this.data,v);}};
 const work=p.enableCommissionReminder();assert.equal(p.data.c.reminder.remaining,0);finish({ok:true});await work;assert.equal(p.data.c.reminder.remaining,1);assert.equal(p.data.reminderBusy,false);
});

