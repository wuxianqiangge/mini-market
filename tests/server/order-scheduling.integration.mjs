import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {pool} from '../../server/src/db.js';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated test database');
after(()=>pool.end());

test('indexed scheduling rotates 51 PROCESSING refunds and non-expiring payments without channel dispatch',async()=>{
 const db=await pool.connect();let refunds=0,payments=0;
 try{
  assert.ok((await db.query("SELECT to_regprocedure('public.schedule_order_worker()') fn")).rows[0].fn,'apply 062-order-worker-schedule.sql first');
  // Real SQL/trigger behavior, temporary business rows, and no WeChat transport.
  for(const sql of [
   "CREATE TEMP TABLE orders(id uuid PRIMARY KEY,status text,payment_channel text DEFAULT 'WECHAT',payment_expires_at timestamptz,refund_stage text DEFAULT 'none',refund_response_due_at timestamptz,receipt_due_at timestamptz,risk_hold boolean DEFAULT false)",
   'CREATE TEMP TABLE order_worker_schedule(order_id uuid PRIMARY KEY,next_check_at timestamptz NOT NULL)',
   'CREATE INDEX ON order_worker_schedule(next_check_at,order_id)',
   'CREATE TEMP TABLE order_job_failures(order_id uuid PRIMARY KEY,retry_at timestamptz,attempts integer DEFAULT 1,last_code text,updated_at timestamptz)',
   'CREATE TEMP TABLE wechat_payments(order_id uuid PRIMARY KEY,next_check_at timestamptz)',
   'CREATE TEMP TABLE delivery_evidence(order_id uuid PRIMARY KEY)',
   'CREATE TEMP TABLE platform_controls(id integer,settings jsonb)',
   "INSERT INTO platform_controls VALUES(1,'{\"settlements_open\":true}')",
   'CREATE TRIGGER temp_orders_schedule AFTER INSERT OR UPDATE OF status,payment_channel,payment_expires_at,refund_stage,refund_response_due_at,receipt_due_at,risk_hold ON orders FOR EACH ROW EXECUTE FUNCTION public.schedule_order_worker()'
  ])await db.query(sql);
  const context=vm.createContext({pool:db,transaction:async action=>{await db.query('BEGIN');try{const result=await action(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}},locked:async(db,id)=>(await db.query('SELECT *,clock_timestamp() server_now FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0],due:(v,n)=>v&&+new Date(v)<=+new Date(n),refundLocked:async()=>{refunds++;return false;},queryWechatOrder:async(db,o)=>{payments++;await db.query("UPDATE wechat_payments SET next_check_at=clock_timestamp()+interval '1 minute' WHERE order_id=$1",[o.id]);},console});
  const source=fs.readFileSync(new URL('../../server/src/orders.js',import.meta.url),'utf8');vm.runInContext(source.slice(source.indexOf('export async function processDueOrders')).replace('export ',''),context);
  await db.query("INSERT INTO orders(id,status) SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'REFUNDING' FROM generate_series(1,51) n");
  assert.equal((await context.processDueOrders()).checked,50);assert.equal((await context.processDueOrders()).checked,1);assert.equal(refunds,51);assert.equal((await context.processDueOrders()).checked,0);
  await db.query("UPDATE orders SET status='PENDING_PAYMENT',payment_expires_at=NULL");
  await db.query("INSERT INTO wechat_payments SELECT id,clock_timestamp()-interval '1 minute' FROM orders");
  assert.equal((await context.processDueOrders()).checked,50);assert.equal((await context.processDueOrders()).checked,1);assert.equal(payments,51);assert.equal((await context.processDueOrders()).checked,0);
  // A manual sync may move only the existing payment check forward. It must
  // remain excluded even if its scheduler metadata still says it is due.
  await db.query("UPDATE order_worker_schedule SET next_check_at=clock_timestamp()-interval '1 minute'");await db.query("UPDATE wechat_payments SET next_check_at=clock_timestamp()+interval '1 hour'");assert.equal((await context.processDueOrders()).checked,0);
  await db.query("UPDATE orders SET status='DELIVERED',receipt_due_at=clock_timestamp()-interval '1 day',risk_hold=false");await db.query('INSERT INTO delivery_evidence SELECT id FROM orders');await db.query("UPDATE platform_controls SET settings='{\"settlements_open\":false}'");assert.equal((await context.processDueOrders()).checked,0,'paused settlements must not be selected');
  await db.query('UPDATE orders SET risk_hold=true');assert.equal((await db.query('SELECT count(*) n FROM order_worker_schedule')).rows[0].n,'0','risk holds remove automatic receipt schedules');
  await db.query("UPDATE orders SET status='COMPLETED'");assert.equal((await db.query('SELECT count(*) n FROM order_worker_schedule')).rows[0].n,'0','terminal states remove disposable metadata');
 }finally{db.release(true);}
});
