import test from 'node:test';
import assert from 'node:assert/strict';
import {validateAnnouncement,announcementView,validateBuyerConfig,buyerMessage,sendOutcome} from '../../server/src/buyerReminderPolicy.js';
import {notifyOrder} from '../../server/src/orderAccess.js';

test('announcement is plain bounded text with valid time window',()=>{
 const a=validateAnnouncement({enabled:true,text:'  新公告  ',startAt:null,endAt:null});
 assert.equal(a.text,'新公告');assert.equal(announcementView(a,0).text,'新公告');
 assert.throws(()=>validateAnnouncement({...a,text:'<script>x</script>'}));
 assert.throws(()=>validateAnnouncement({...a,startAt:'2026-10-20',endAt:'2026-10-19'}));
 assert.equal(announcementView({...a,startAt:'2026-10-20T00:00:00Z'},0).text,'');
});
const config={enabled:true,state:'trial',templates:{delivery:{id:'a'.repeat(43),fields:{order:'character_string1',title:'thing2',quantity:'number3',time:'time4',remark:'thing5'}},refund:{id:'b'.repeat(43),fields:{order:'character_string1',title:'thing2',amount:'amount3',time:'time4',method:'phrase3'}}}};
test('buyer templates require actual field mappings and unique keys',()=>{
 assert.equal(validateBuyerConfig(config).templates.delivery.id,config.templates.delivery.id);
 assert.throws(()=>validateBuyerConfig({...config,templates:{...config.templates,delivery:{id:config.templates.delivery.id,fields:{}}}}));
 assert.throws(()=>validateBuyerConfig({...config,state:'fake'}));
 assert.throws(()=>validateBuyerConfig({...config,templates:{...config.templates,delivery:{...config.templates.delivery,fields:{...config.templates.delivery.fields,title:'https://evil'}}}}));
});
test('buyer payload uses business code, real confirmed amounts and bounded text',()=>{
 const row={order_id:'abc',public_no:12,snapshot:{title:'怪'.repeat(40)},wechat_paid:500,price:600,payment_channel:'WECHAT',created_at:'2026-10-18T01:00:00Z'};
 const m=buyerMessage(config,'refund',row);
 assert.equal(m.data.character_string1.value,'MM000012');assert.equal(m.data.amount3.value,'6.00');
 assert.equal([...m.data.thing2.value].length,20);assert.equal(m.miniprogram_state,'trial');
 assert.equal(buyerMessage(config,'delivery',row).data.number3.value,'1');
 assert.throws(()=>buyerMessage(config,'refund',{...row,price:-1}));
});
test('permanent refusal is not retried; uncertain network outcome is not blindly resent',()=>{
 assert.equal(sendOutcome({wechatCode:43101}).status,'failed');
 assert.equal(sendOutcome({wechatCode:47003}).status,'failed');
 assert.equal(sendOutcome({wechatCode:-1},1).status,'pending');
 assert.equal(sendOutcome(new Error('network')).status,'unknown');
 assert.equal(sendOutcome({wechatCode:-1},4).status,'failed');
});
test('unpaid cancellation never sends seller notifications; paid events retain both recipients',async()=>{
 const calls=[];const db={query:async(sql,args)=>{calls.push(args);return {rows:[]};}};
 await notifyOrder(db,{id:'o',buyer_id:'buyer',seller_id:'seller',paid_at:null},'cancelled','取消');
 assert.deepEqual(calls.map(a=>a[0]),['buyer']);calls.length=0;
 await notifyOrder(db,{id:'o',buyer_id:'buyer',seller_id:'seller',paid_at:new Date()},'paid','已付款');
 assert.deepEqual(calls.map(a=>a[0]),['buyer','seller']);
});
