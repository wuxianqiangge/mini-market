import {acceptLegalFixture} from './legal-fixture.mjs';
import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
process.env.PHONE_AUTH_REQUIRED='false';process.env.CONSUMPTION_POINTS_ENABLED='true';
const {pool,transaction}=await import('../../server/src/db.js');
const {checkout,pay,ship,receipt,cancel,dispute,resolveDispute,processDueOrders}=await import('../../server/src/orders.js');
const {entry,lockWallets}=await import('../../server/src/money.js');
const {siteSetting,saveSiteSetting}=await import('../../server/src/siteSettings.js');
const {acceptBuyerSubscription}=await import('../../server/src/buyerSubscriptions.js');
const {createBuyerReminderWorker}=await import('../../server/src/buyerReminderWorker.js');
const {initialBuyerConfig}=await import('../../server/src/buyerReminderPolicy.js');
after(()=>pool.end());
async function person(amount=0){const u={id:randomUUID(),nickname:'隔离提醒检查'};await transaction(async db=>{
 await db.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$2,$3,now()-interval '8 days')",[u.id,u.id,u.nickname]);await db.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);
 if(amount){await lockWallets(db,[u.id]);await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,income,external_reference,verified_by,evidence_reference) VALUES($1,$2,'isolated-test-seed',$2,$3,0,$4,'isolated-test','fixture')",[randomUUID(),u.id,amount,'fixture:'+u.id]);await entry(db,u.id,'isolated-test-seed',u.id,[amount,0,0,0]);}
});return acceptLegalFixture(pool,u);}

test('disabled reminder retention keeps ongoing and recently finished consents, expires only safe records',async()=>{
 const original=await siteSetting('buyer_notifications',{fresh:true});let worker;
 try{
  await saveSiteSetting('buyer_notifications',{revision:original.revision,settings:{...initialBuyerConfig,enabled:true}},'isolated-retention');
  const ids=[];const {receipt}=await import('../../server/src/orders.js');
  for(const mode of ['active','recent','old']){
   const b=await person(100),s=await person(),g=randomUUID();
   await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'提醒保留边界','其他',100,1,'[]')",[g,s.id]);
   const o=(await checkout(b,{goodId:g,expectedPriceMinor:100},randomUUID())).order.id;await pay(b,o,{paymentChoice:'CONSUMPTION'});
   await acceptBuyerSubscription(b,{orderId:o,accepted:['refund'],templates:{refund:initialBuyerConfig.templates.refund.id}});
   if(mode!=='active'){await ship(s,o,{});await receipt(b,o);}
   await pool.query("UPDATE buyer_notification_consents SET accepted_at=now()-interval '91 days' WHERE order_id=$1",[o]);
   if(mode==='old')await pool.query("UPDATE orders SET completed_at=now()-interval '8 days' WHERE id=$1",[o]);ids.push(o);
  }
  const current=await siteSetting('buyer_notifications',{fresh:true});await saveSiteSetting('buyer_notifications',{revision:current.revision,settings:{...initialBuyerConfig,enabled:false}},'isolated-retention');
  const runtimeTransaction=fn=>transaction(async db=>{await db.query('SET LOCAL ROLE shop_runtime');return fn(db);});
  worker=createBuyerReminderWorker({pool:{query:(q,a)=>runtimeTransaction(db=>db.query(q,a))},transaction:runtimeTransaction,getConfig:()=>siteSetting('buyer_notifications'),client:{request:async()=>assert.fail('disabled reminders must not send')},intervalMs:3600000});
  worker.start();await worker.kick();await worker.stop();
  const count=async id=>Number((await pool.query('SELECT count(*) n FROM buyer_notification_consents WHERE order_id=$1',[id])).rows[0].n);
  assert.equal(await count(ids[0]),1);assert.equal(await count(ids[1]),1);assert.equal(await count(ids[2]),0);
 }finally{await worker?.stop();const latest=await siteSetting('buyer_notifications',{fresh:true});await saveSiteSetting('buyer_notifications',{revision:latest.revision,settings:original.settings},'isolated-retention-restore');}
});
test('actual database: buyer consent ownership, atomic task, duplicate event and unpaid seller silence',async()=>{
 const original=await siteSetting('buyer_notifications',{fresh:true});let worker;
 try{
  await saveSiteSetting('buyer_notifications',{revision:original.revision,settings:{...initialBuyerConfig,enabled:true}},'isolated-test');
  const buyer=await person(100),seller=await person(),good=randomUUID();
  await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'提醒测试','其他',100,2,'[]')",[good,seller.id]);
  const order=(await checkout(buyer,{goodId:good,expectedPriceMinor:100},randomUUID())).order.id;
  await pay(buyer,order,{paymentChoice:'CONSUMPTION'});
  const consent={orderId:order,accepted:['delivery','refund'],templates:Object.fromEntries(Object.entries(initialBuyerConfig.templates).map(([k,v])=>[k,v.id]))};
  await assert.rejects(()=>acceptBuyerSubscription(seller,consent),e=>e.status===404);
  await assert.rejects(()=>acceptBuyerSubscription(buyer,{...consent,templates:{delivery:'wrong'}}),e=>e.status===409);
  await acceptBuyerSubscription(buyer,consent);await ship(seller,order,{});
  assert.equal((await pool.query('SELECT count(*)::int n FROM buyer_notification_tasks WHERE order_id=$1',[order])).rows[0].n,1);
  await pool.query("INSERT INTO notifications(user_id,order_id,kind,content) VALUES($1,$2,'delivered','duplicate') ON CONFLICT DO NOTHING",[buyer.id,order]);
  assert.equal((await pool.query('SELECT count(*)::int n FROM buyer_notification_tasks WHERE order_id=$1',[order])).rows[0].n,1);
  const runtimeTransaction=fn=>transaction(async db=>{await db.query('SET LOCAL ROLE shop_runtime');return fn(db);});
  const runtimePool={query:(sql,args)=>runtimeTransaction(db=>db.query(sql,args))};
  let sends=0;worker=createBuyerReminderWorker({pool:runtimePool,transaction:runtimeTransaction,getConfig:()=>siteSetting('buyer_notifications'),client:{request:async(path,data)=>{assert.equal(data.touser,buyer.id);assert.equal(data.template_id,initialBuyerConfig.templates.delivery.id);sends++;return {errcode:0};}},intervalMs:3600000});
  worker.start();await worker.kick();
  for(let i=0;i<10;i++){const state=(await pool.query('SELECT status FROM buyer_notification_tasks WHERE order_id=$1',[order])).rows[0].status;if(state!=='pending')break;await worker.kick();}
  await worker.stop();assert.equal(sends,1);assert.equal((await pool.query('SELECT status FROM buyer_notification_tasks WHERE order_id=$1',[order])).rows[0].status,'sent');
  await receipt(buyer,order);
  const unpaid=(await checkout(buyer,{goodId:good,expectedPriceMinor:100},randomUUID())).order.id;await cancel(buyer,unpaid);
  assert.equal((await pool.query('SELECT count(*)::int n FROM notifications WHERE order_id=$1 AND user_id=$2',[unpaid,seller.id])).rows[0].n,0);
  const refundBuyer=await person(100),refunded=(await checkout(refundBuyer,{goodId:good,expectedPriceMinor:100},randomUUID())).order.id;
  await pay(refundBuyer,refunded,{paymentChoice:'CONSUMPTION'});
  await acceptBuyerSubscription(refundBuyer,{...consent,orderId:refunded,accepted:['refund']});
  await dispute(refundBuyer,refunded,{kind:'complaint',reason:'隔离退款提醒核查'});await resolveDispute(refunded,'refund','隔离核查通过','isolated-test');
  assert.equal((await pool.query('SELECT count(*)::int n FROM buyer_notification_tasks WHERE order_id=$1',[refunded])).rows[0].n,0,'approval is not refund success');
  await processDueOrders();let refundSends=0;
  worker=createBuyerReminderWorker({pool:runtimePool,transaction:runtimeTransaction,getConfig:()=>siteSetting('buyer_notifications'),client:{request:async(path,data)=>{assert.equal(data.touser,refundBuyer.id);assert.equal(data.template_id,initialBuyerConfig.templates.refund.id);assert.equal(data.data.amount1.value,'1.00');assert.equal(data.data.phrase3.value,'原路退回');refundSends++;return {errcode:0};}},intervalMs:3600000});
  worker.start();await worker.kick();await worker.stop();assert.equal(refundSends,1);
  assert.equal((await pool.query('SELECT status FROM buyer_notification_tasks WHERE order_id=$1',[refunded])).rows[0].status,'sent');
  const home=await siteSetting('announcement',{fresh:true});await saveSiteSetting('announcement',{revision:home.revision,settings:{enabled:false,text:'',startAt:null,endAt:null}},'isolated-test');
  await assert.rejects(()=>saveSiteSetting('announcement',{revision:home.revision,settings:{enabled:true,text:'stale'}},'isolated-test'),e=>e.status===409);
 }finally{
  await worker?.stop();const current=await siteSetting('buyer_notifications',{fresh:true});await saveSiteSetting('buyer_notifications',{revision:current.revision,settings:original.settings},'isolated-test-restore');
 }
});
