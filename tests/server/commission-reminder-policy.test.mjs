import test from 'node:test';import assert from 'node:assert/strict';
test('claim notification uses title, Beijing time and the approved template fields',async()=>{
 const {commissionMessage}=await import('../../server/src/commissionReminders.js');const m=commissionMessage({commission_id:'abc',title:'很长的中文委托标题'.repeat(5),event_at:'2026-11-01T05:00:00Z'});
 assert.equal(m.template_id,'EXAMPLE_TEMPLATE_COMMISSION_CLAIM_ONLY');assert.equal([...m.data.thing1.value].length,20);assert.equal(m.data.time4.value,'2026-11-01 13:00:00');assert.match(m.data.thing5.value,/接单/);assert.equal(m.page,'pages/commissions/detail?id=abc');
});
