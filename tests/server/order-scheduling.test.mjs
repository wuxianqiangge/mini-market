import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function fixture(count=51,status='REFUNDING'){
 let clock=100000,calls=0;const orders=Array.from({length:count},(_,i)=>({id:String(i).padStart(3,'0'),status,payment_channel:'WECHAT',created_at:i,server_now:new Date(clock)})),scheduled=new Map(orders.map(o=>[o.id,0]));
 const db={query:async(sql,args)=>{
  if(sql.includes('SELECT id FROM ('))return {rows:orders.slice(0,50)};
  if(sql.includes('FROM order_worker_schedule s'))return {rows:orders.filter(o=>scheduled.get(o.id)<=clock).sort((a,b)=>scheduled.get(a.id)-scheduled.get(b.id)||a.id.localeCompare(b.id)).slice(0,args[0])};
  if(sql.includes('SELECT next_check_at FROM order_worker_schedule'))return {rows:[{next_check_at:new Date(scheduled.get(args[0]))}]};
  if(sql.startsWith('SELECT 1 FROM wechat_payments'))return {rows:[{exists:1}]};
  if(sql.includes('UPDATE order_worker_schedule'))scheduled.set(args[0],clock+60000);
  return {rows:[]};
 }};
 const context=vm.createContext({pool:db,transaction:async f=>f(db),locked:async(_db,id)=>({...orders.find(o=>o.id===id),server_now:new Date(clock)}),due:(v,n)=>v&&+new Date(v)<=+new Date(n),refundLocked:async()=>{calls++;},queryWechatOrder:async()=>{calls++;},console});
 const source=fs.readFileSync('server/src/orders.js','utf8');vm.runInContext(source.slice(source.indexOf('export async function processDueOrders')).replace('export ',''),context);
 return {run:context.processDueOrders,scheduled,advance:n=>{clock+=n;},calls:()=>calls,now:()=>clock};
}
test('51 normal PROCESSING refunds rotate instead of permanently rechecking the oldest 50',async()=>{const f=fixture();const first=await f.run();assert.equal(first.checked,50);await f.run();assert.equal(f.calls(),51);assert.ok(f.scheduled.get('050')>f.now());});
test('non-expiring pending WeChat orders rotate while normal minute checks are preserved',async()=>{const f=fixture(51,'PENDING_PAYMENT');await f.run();await f.run();assert.equal(f.calls(),51);await f.run();assert.equal(f.calls(),51);f.advance(60001);await f.run();assert.equal(f.calls(),101);});
test('time budget stops before starting another order and checked counts actual execution',async()=>{const f=fixture(10);let reads=0;const result=await f.run({budgetMs:45,now:()=>++reads===1?0:reads<4?0:50});assert.ok(result.checked<10);assert.equal(result.checked,f.calls());assert.equal(result.stopReason,'time-budget');});
test('one invocation never executes more than fifty orders',async()=>{const f=fixture(120);assert.equal((await f.run({limit:200})).checked,50);assert.equal(f.calls(),50);});

test('business jobs run even when order selection fails',async()=>{const steps=[],state={};const c=vm.createContext({runMerchantJobs:async()=>{steps.push('merchant');return {};},processDueOrders:async()=>{steps.push('orders');throw Error('offline selection failure');},pool:{end:async()=>steps.push('end')},process:state,console:{log(){},error(){}}});const source=fs.readFileSync('server/src/order-worker.js','utf8').replace(/^import .*;\r?\n/gm,'');await vm.runInContext('(async()=>{'+source+'})()',c);assert.deepEqual(steps,['merchant','orders','end']);assert.equal(state.exitCode,1);});
