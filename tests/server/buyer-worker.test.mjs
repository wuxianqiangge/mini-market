import test from 'node:test';import assert from 'node:assert/strict';
import {createBuyerReminderWorker} from '../../server/src/buyerReminderWorker.js';
import {initialBuyerConfig} from '../../server/src/buyerReminderPolicy.js';
async function run({error,consent=true,closed=false,kind='delivery',status='DELIVERED'}={}){
 let sends=0,claimed=false;const statuses=[];
 const task={id:1,notification_id:3,user_id:'buyer',order_id:'order',kind,attempts:1};
 const row={order_id:'order',public_no:1,price:100,snapshot:{title:'怪物'},status,openid:'never-log',closed_at:closed?new Date():null,template_id:initialBuyerConfig.templates[kind].id,accepted_at:consent?new Date(Date.now()-5000):null,created_at:new Date()};
 const pool={query:async(sql,args=[])=>{
  if(sql.startsWith('SELECT * FROM buyer_notification_tasks'))return {rows:claimed?[]:[task]};
  if(sql.includes('RETURNING *')){claimed=true;return {rows:[task]};}
  if(sql.includes('SELECT o.id order_id'))return {rows:[row]};
  if(sql.startsWith('UPDATE buyer_notification_tasks SET status=$2'))statuses.push(args[1]);
  return {rows:[]};
 }};
 const worker=createBuyerReminderWorker({pool,transaction:fn=>fn(pool),getConfig:async()=>({settings:{...initialBuyerConfig,enabled:true}}),client:{request:async()=>{sends++;if(error)throw error;return {errcode:0};}},intervalMs:3600000});
 worker.start();await worker.kick();await worker.stop();return {sends,statuses};
}
test('delivery worker sends only eligible buyer event and records provider acceptance',async()=>{
 assert.deepEqual(await run(),{sends:1,statuses:['sent']});
});
test('worker suppresses missing consent, closed users and stale order status',async()=>{
 for(const input of [{consent:false},{closed:true},{status:'COMPLETED'}])assert.deepEqual(await run(input),{sends:0,statuses:['skipped']});
});
test('worker handles provider refusal and ambiguous transport distinctly',async()=>{
 assert.deepEqual(await run({error:{wechatCode:43101}}),{sends:1,statuses:['failed']});
 assert.deepEqual(await run({error:new Error('secret network detail')}),{sends:1,statuses:['unknown']});
 assert.deepEqual(await run({error:{wechatCode:-1}}),{sends:1,statuses:['pending']});
});

test('disabled reminders still perform bounded hourly retention without sending or repeated cleanup',async()=>{
 const sql=[];const db={query:async q=>{sql.push(q);return {rows:[],rowCount:0};}};
 const worker=createBuyerReminderWorker({pool:db,transaction:fn=>fn(db),getConfig:async()=>({settings:{...initialBuyerConfig,enabled:false}}),client:{request:async()=>assert.fail('must not send')},intervalMs:3600000});
 worker.start();await worker.kick();await worker.kick();await worker.stop();
 const deletes=sql.filter(s=>s.startsWith('DELETE'));assert.equal(deletes.length,2);assert.ok(deletes.every(s=>/LIMIT 200/.test(s)));assert.match(deletes.find(s=>s.includes('consents')),/ORDER BY c.accepted_at/);assert.match(deletes.find(s=>s.includes('consents')),/o.status IN \('COMPLETED','CANCELLED','REFUNDED'\)/);
 assert.ok(sql.some(s=>s.includes("status='skipped'")&&s.includes("interval '7 days'")));
});
