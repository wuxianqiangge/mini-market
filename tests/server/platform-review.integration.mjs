import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {pool,transaction} from '../../server/src/db.js';
import {platformAccounting} from '../../server/src/platformAccounting.js';
import {controls,saveControls} from '../../server/src/controls.js';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated test database');
after(()=>pool.end());
test('platform available totals exclude active payment holds and include undated cooling funds',async()=>{
 await transaction(async db=>{
  // Temporary relations keep this aggregate regression independent of shared fixtures.
  for(const sql of [
   'CREATE TEMP TABLE point_sources(consumption bigint,income bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE admin_corrections(amount bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE wechat_payment_receipts(amount bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE wechat_refund_receipts(amount bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE active_wechat_offsets(consumption_offset bigint,income_offset bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE active_wechat_income_holds(lot_id integer,amount bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE wallets(spendable bigint,sale_frozen bigint,withdrawal_frozen bigint,withdrawable bigint) ON COMMIT DROP',
   'CREATE TEMP TABLE income_lots(id integer,remaining bigint,held boolean,unlock_at timestamptz) ON COMMIT DROP',
   'CREATE TEMP TABLE withdrawals(amount bigint,net bigint,fee bigint,status text) ON COMMIT DROP',
   'CREATE TEMP TABLE ledger(spendable_delta bigint,sale_frozen_delta bigint,withdrawal_frozen_delta bigint,withdrawable_delta bigint) ON COMMIT DROP',
   'INSERT INTO point_sources VALUES(0,14000)',
   'INSERT INTO wallets VALUES(0,0,0,14000)',
   'INSERT INTO ledger VALUES(0,0,0,14000)',
   "INSERT INTO income_lots VALUES(1,10000,false,now()-interval '1 day'),(2,2000,false,NULL),(3,2000,true,NULL)",
   'INSERT INTO active_wechat_offsets VALUES(0,8000)',
   'INSERT INTO active_wechat_income_holds VALUES(1,5000),(1,3000)'
  ])await db.query(sql);
  const report=await platformAccounting(db);assert.equal(report.eligible,'2000');assert.equal(report.cooling,'2000');assert.equal(report.risk_held,'2000');assert.equal(report.payment_held,'8000');assert.equal(report.ok,true);
 });
});

test('configuration saves recheck the snapshot after waiting for a concurrent pause lock',async()=>{
 const original=await controls(pool),baseline={...original,orders_open:true,withdrawals_open:true,settlements_open:true},blocker=await pool.connect();let waiting,committed=false;
 try{
  await saveControls(baseline,'isolated-baseline');
  await blocker.query('BEGIN');await blocker.query('SELECT settings FROM platform_controls WHERE id=1 FOR UPDATE');
  waiting=saveControls({...baseline,expected:{...baseline}},'isolated-stale-admin',{requireExpected:true});
  // Attach the assertion immediately so a rejection is never unhandled.
  const rejected=assert.rejects(waiting,{status:409});
  let blocked=false;for(let i=0;i<50;i++){const {rows}=await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query='SELECT settings FROM platform_controls WHERE id=1 FOR UPDATE') blocked");if(rows[0].blocked){blocked=true;break;}await new Promise(r=>setTimeout(r,20));}
  assert.equal(blocked,true,'CAS save must wait for the settings row lock');
  await blocker.query('UPDATE platform_controls SET settings=$1,updated_at=now() WHERE id=1',[{...original,orders_open:false,withdrawals_open:false,settlements_open:false}]);await blocker.query('COMMIT');committed=true;
  await rejected;const paused=await controls(pool);assert.equal(paused.orders_open,false);assert.equal(paused.withdrawals_open,false);assert.equal(paused.settlements_open,false);
  await saveControls({...original,expected:paused},'isolated-restore-admin',{requireExpected:true});
 }finally{
  if(!committed)await blocker.query('ROLLBACK');blocker.release();if(waiting)await waiting.catch(()=>{});await saveControls(original,'isolated-cleanup');
 }
});
