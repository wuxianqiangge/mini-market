import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated test database');
const {pool}=await import('../../server/src/db.js');
const {businessSummary,platformFeeSummary,businessWindow}=await import('../../server/src/businessMetrics.js');
const {runMerchantJobs}=await import('../../server/src/merchantJobs.js');
after(()=>pool.end());
async function fixture(action){
 const db=await pool.connect();await db.query('BEGIN');
 try{
   const b=randomUUID(),s=randomUUID(),g=randomUUID();
   for(const id of [b,s]){await db.query("INSERT INTO users(id,openid,nickname) VALUES($1::uuid,$1::text,'经营统计测试')",[id]);await db.query('INSERT INTO wallets(user_id,sale_frozen) VALUES($1,$2)',[id,id===s?10001:0]);}
   await db.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'经营统计测试','其他',10001,1,'[]')",[g,s]);
   const order=async({age=0,status='COMPLETED',amount=10001}={})=>{
     const id=randomUUID();
     await db.query(`INSERT INTO orders(id,good_id,buyer_id,seller_id,price,snapshot,status,payment_spendable,payment_withdrawable,
       payment_choice,payment_channel,paid_at,shipped_at,completed_at,category,policy)
       VALUES($1,$2,$3,$4,$5,'{}',$6,$5,0,'CONSUMPTION','POINTS',now()-($7+1)*interval '1 day',
       now()-($7+1)*interval '1 day'+interval '2 hours',now()-$7*interval '1 day','其他','{}')`,[id,g,b,s,amount,status,age]);return id;
   };
   await db.query('SET LOCAL ROLE shop_runtime');
   await action({db,b,s,g,order});
 }finally{await db.query('ROLLBACK');db.release();}
}
test('projection is transactional, idempotent, refund removes valid sales but retains first shipment',()=>fixture(async({db,b,s,order})=>{
 const id=await order();let summary=(await businessSummary(db,[b,s])).get(s);
 assert.equal(summary.sold30Minor,'10001');assert.equal(summary.soldCount,'1');assert.equal(summary.shipping30Count,'1');assert.equal(summary.shipping30Ms,'7200000');
 await Promise.all([db.query('SELECT apply_order_business_metrics($1)',[id]),db.query('SELECT apply_order_business_metrics($1)',[id])]);
 assert.equal((await businessSummary(db,[s])).get(s).soldCount,'1');
 await db.query("SELECT set_config('market.order_actor','isolated-business-test',true),set_config('market.order_role','admin',true),set_config('market.order_action','business-projection-test',true)");
 await db.query("INSERT INTO admin_refunds(order_id,actor,reason,prior_status,amount) VALUES($1,'isolated-business-test','隔离测试退款','COMPLETED',10001)",[id]);
 await db.query("UPDATE orders SET status='DISPUTED',dispute_status='open',dispute_from_status='COMPLETED',dispute_revision=dispute_revision+1,refund_stage='platform_review' WHERE id=$1",[id]);
 assert.equal((await businessSummary(db,[s])).get(s).sold30Minor,'0');
 await db.query("UPDATE orders SET status='REFUNDING',refund_stage='approved' WHERE id=$1",[id]);
 await db.query("INSERT INTO ledger(user_id,kind,reference,spendable_delta) VALUES($1,'purchase-refunded',$2,10001)",[b,id]);
 await db.query("INSERT INTO ledger(user_id,kind,reference,sale_frozen_delta) VALUES($1,'sale-refunded',$2,-10001)",[s,id]);
 await db.query("UPDATE orders SET status='REFUNDED',refunded_at=clock_timestamp(),dispute_status='resolved' WHERE id=$1",[id]);
 await db.query('SELECT apply_order_business_metrics($1)',[id]);
 summary=(await businessSummary(db,[s])).get(s);assert.equal(summary.soldMinor,'0');assert.equal(summary.shipping30Count,'1');assert.equal(summary.refundedSoldMinor,'10001');
}));
test('historical refunded rows cannot create negative recent buckets; large totals stay strings',()=>fixture(async({db,s,order})=>{
 await order({age:100,status:'REFUNDED'});
 assert.equal((await businessSummary(db,[s])).get(s).sold30Minor,'0');
 assert.equal((await db.query('SELECT count(*) n FROM business_user_days WHERE user_id=$1',[s])).rows[0].n,'0');
 await db.query("UPDATE business_user_totals SET sold_minor=9007199254740993 WHERE user_id=$1",[s]);
 assert.equal((await businessSummary(db,[s])).get(s).soldMinor,'9007199254740993');
}));
test('30-day window excludes day 30, includes day 29 and exact 100 points stays below upgrade threshold',()=>fixture(async({db,s,order})=>{
 await order({age:29,amount:10000});await order({age:30,amount:777});
 assert.equal((await businessSummary(db,[s])).get(s).sold30Minor,'10000');
 await order({amount:1});assert.equal((await businessSummary(db,[s])).get(s).sold30Minor,'10001');
}));
test('unknown withdrawals are pending estimates only; confirmed fee totals reconcile',()=>fixture(async({db,s})=>{
 const before=await platformFeeSummary(db),id=randomUUID();
 await db.query("INSERT INTO withdrawals(id,user_id,amount,fee,net,status,fee_bps) VALUES($1,$2,1000,150,850,'pending',1500)",[id,s]);
 const pending=await platformFeeSummary(db);assert.equal(pending.feesMinor,before.feesMinor);assert.equal(BigInt(pending.pendingFeesMinor)-BigInt(before.pendingFeesMinor),150n);
 // A paid fixture is inserted directly inside this rolled-back test, never a real disbursement.
 await db.query("INSERT INTO withdrawals(id,user_id,amount,fee,net,status,fee_bps,payout_reference,settled_at) VALUES($1::uuid,$2,1000,150,850,'paid',1500,$1::text,clock_timestamp())",[randomUUID(),s]);
 const paid=await platformFeeSummary(db);assert.equal(BigInt(paid.feesMinor)-BigInt(before.feesMinor),150n);
 assert.equal(BigInt(paid.paidAmountMinor)-BigInt(before.paidAmountMinor),BigInt(paid.netPaidMinor)-BigInt(before.netPaidMinor)+150n);
}));
test('backfill accepts strict bounded batches and eventually reaches readiness',async()=>{
 for(let i=0;i<50;i++){const result=await runMerchantJobs({limit:20,budgetMs:2000});assert.ok(result.processed<=20);if(!result.remaining)return;}
 assert.fail('isolated fixture history did not finish in 1000 rows');
});
