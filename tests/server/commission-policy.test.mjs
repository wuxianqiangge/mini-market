import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCommission,validateResponse,effectiveCommission,validateCommissionSettings} from '../../server/src/commissionPolicy.js';
const input={type:'monster',title:'寻找游戏怪物',description:'需要火属性，可站内沟通',quantity:2,hours:24,budgetMinor:1200,details:{conditions:'火属性'}};
test('three commission types preserve distinct requirements without images or fees',()=>{
 for(const type of ['monster','companion','other']){const r=validateCommission({...input,type,details:{conditions:'火',people:2,timeRequirement:'晚上八点'}});assert.equal(r.type,type);assert.equal(r.hours,24);assert.equal(r.budgetMinor,1200);assert.ok(!('images' in r));assert.equal(r.quantity,type==='monster'?2:1);}
 assert.equal(validateCommission({...input,budgetMinor:null}).budgetMinor,null);
 assert.throws(()=>validateCommission({...input,images:['unsafe']}),/图片/);
 assert.throws(()=>validateCommission({...input,type:'service'}),/类型/);
});
test('hours, quantities, text and integer money are checked server side',()=>{
 for(const patch of [{hours:0},{hours:169},{hours:1.5},{quantity:0},{budgetMinor:-1},{budgetMinor:0.5},{title:''},{description:''},{description:'<script>alert(1)</script>'}])assert.throws(()=>validateCommission({...input,...patch}));
 assert.throws(()=>validateCommission({...input,hours:25},24),/小时/);
 assert.equal(validateCommission({...input,hours:1}).hours,1);
});
test('responses may negotiate before a good exists and never contain payment state',()=>{
 const r=validateResponse({quoteMinor:null,note:'我可以提供，先沟通'});assert.equal(r.quoteMinor,null);assert.equal(r.note,'我可以提供，先沟通');assert.ok(!('paid' in r));
 assert.throws(()=>validateResponse({quoteMinor:1.1,note:'可以'}));
});
test('unclaimed expired is terminal, claimed work survives recruiting expiry, only true completed orders count',()=>{
 const now=Date.now(),row={status:'open',claim_user_id:null,expires_at:new Date(now-1),quantity:2,completed_count:0};
 assert.equal(effectiveCommission(row,now),'expired');
 assert.equal(effectiveCommission({...row,status:'in_progress',claim_user_id:'a'},now),'in_progress');
 assert.equal(effectiveCommission({...row,status:'in_progress',claim_user_id:'a',completed_count:1},now),'in_progress');
 assert.equal(effectiveCommission({...row,status:'in_progress',claim_user_id:'a',completed_count:2},now),'completed');
 assert.equal(effectiveCommission({...row,status:'cancelled',completed_count:2},now),'cancelled');
});
test('persistent settings have bounded limits, version and hour cap',()=>{
 assert.deepEqual(validateCommissionSettings({maxActive:5,maxHours:168,revision:'1'}),{maxActive:5,maxHours:168,revision:'1'});
 for(const patch of [{maxActive:-1},{maxHours:0},{maxActive:1001},{revision:'x'}])assert.throws(()=>validateCommissionSettings({maxActive:5,maxHours:168,revision:'1',...patch}));
});
