const test=require('node:test');
const assert=require('node:assert/strict');
const policy={cancel_limit:3,cancel_window_minutes:30,cancel_block_minutes:30};
const base=Date.parse('2026-10-19T00:00:00Z');
const at=m=>new Date(base+m*60000);
const load=()=>import('../server/src/cancelGuard.js');
test('default cancellation policy uses three in thirty minutes with three hour blocking',async()=>{
 const {defaults}=await import('../server/src/riskPolicy.js');
 for(const [key,value] of Object.entries({...policy,cancel_block_minutes:180}))assert.equal(defaults[key],value);
 const {nextCancelState}=await load();let state=null;for(const minute of [0,1,2])state=nextCancelState(state,defaults,at(minute));
 assert.equal(+new Date(state.blocked_until),+at(182));
});
test('three consecutive cancellations within a window block new purchases',async()=>{
 const {nextCancelState}=await load();let s=null;
 for(const m of [0,10,20])s=nextCancelState(s,policy,at(m));
 assert.equal(s.consecutive,3);assert.equal(+new Date(s.blocked_until),+at(50));
});
test('sliding window excludes its exact left boundary and retains later cancellations',async()=>{
 const {nextCancelState}=await load();let s=nextCancelState(null,policy,at(0));
 s=nextCancelState(s,policy,at(29));s=nextCancelState(s,policy,at(30));
 assert.equal(s.consecutive,2);assert.equal(s.blocked_until,null);
 s=nextCancelState(s,policy,at(31));assert.equal(s.consecutive,3);assert.equal(+new Date(s.blocked_until),+at(61));
 assert.deepEqual(s.recent_cancels.map(d=>+new Date(d)),[29,30,31].map(m=>+at(m)));
});
test('a cancellation during an active block does not extend its expiry',async()=>{
 const {nextCancelState}=await load();let s=null;
 for(const m of [0,1,2])s=nextCancelState(s,policy,at(m));
 s=nextCancelState(s,policy,at(3));assert.equal(+new Date(s.blocked_until),+at(32));
});
test('each zero policy setting disables the guard',async()=>{
 const {cancelGuardEnabled,nextCancelState}=await load();
 for(const key of Object.keys(policy)){const p={...policy,[key]:0};assert.equal(cancelGuardEnabled(p),false);assert.equal(nextCancelState(null,p,at(0)),null);}
});
test('expired blocks reset the next sequence instead of immediately blocking again',async()=>{
 const {nextCancelState}=await load();let s=null;
 for(const m of [0,1,2])s=nextCancelState(s,policy,at(m));
 s=nextCancelState(s,policy,at(32));assert.equal(s.consecutive,1);assert.equal(s.blocked_until,null);
});
test('threshold changes bound retained cancellations to the current limit and at most one hundred',async()=>{
 const {nextCancelState}=await load();let s=null;
 const large={...policy,cancel_limit:100};
 for(let i=0;i<150;i++)s=nextCancelState(s,large,at(i/100));
 assert.equal(s.recent_cancels.length,100);
 s=nextCancelState(s,{...policy,cancel_limit:2},at(2));assert.equal(s.consecutive,2);assert.equal(s.recent_cancels.length,2);
});
test('disabling stops new recording; re-enabling retains only still recent history',async()=>{
 const {nextCancelState}=await load();let s=nextCancelState(null,policy,at(0));
 const disabled={...policy,cancel_limit:0};assert.equal(nextCancelState(s,disabled,at(1)),s);
 s=nextCancelState(s,policy,at(2));assert.equal(s.consecutive,2);
 s=nextCancelState(s,disabled,at(31));s=nextCancelState(s,policy,at(32));
 assert.equal(s.consecutive,1);assert.equal(s.blocked_until,null);
});
test('purchase restriction error includes an explicit Beijing recovery time',async()=>{
 const {assertCancelPurchaseAllowed}=await load();
 await assert.rejects(assertCancelPurchaseAllowed({query:async()=>({rows:[{blocked_until:at(30)}]})},'buyer',policy),e=>e.publicCode==='PURCHASE_CANCEL_LIMIT' && e.retryAt===at(30).toISOString() && /08:30.*北京时间/.test(e.message));
});
