import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgres:///invalid').pathname!=='/mini_market_integration_test')throw Error('Isolated database only');
process.env.PHONE_AUTH_REQUIRED='false';process.env.WECHAT_PAYOUT_ENABLED='false';
const {pool,transaction}=await import('../../server/src/db.js');
const {entry,lockWallets}=await import('../../server/src/money.js');
const {withdraw}=await import('../../server/src/trading.js');
const {controls,saveControls}=await import('../../server/src/controls.js');
const {recordLegal,legalVersion}=await import('../../server/src/legal.js');
const original=await controls(pool);
after(async()=>{try{await saveControls(original,'source-test-restore');}finally{await pool.end();}});
test('non-cash historical credit is rejected before allocations, withdrawal, wallet freeze or idempotency persist',async()=>{
 await saveControls({...original,withdrawals_open:true,cooling_days:0,new_user_days:0,withdraw_min:1,withdraw_max:0,withdraw_daily_max:0,withdraw_daily_count:0,withdraw_fee_bps:1000},'source-test');
 const u={id:randomUUID(),nickname:'来源冻结前核查'},lot=randomUUID(),key=randomUUID();
 await transaction(async db=>{
  await db.query('INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$2,$3,now()-interval \'30 days\')',[u.id,u.id,u.nickname]);await db.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);await lockWallets(db,[u.id]);
  await recordLegal(db,u.id,{serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:legalVersion,privacyVersion:legalVersion});
  await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,income,external_reference,verified_by,evidence_reference) VALUES($1,$2,'isolated-test-seed',$2,100,$3,'isolated-test','fixture')",[randomUUID(),u.id,'source:'+u.id]);await entry(db,u.id,'isolated-test-seed',u.id,[0,0,0,100]);
  await db.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$2,'isolated-test-seed',100,100,now()-interval '1 day')",[lot,u.id]);
 });
 const before=(await pool.query('SELECT * FROM wallets WHERE user_id=$1',[u.id])).rows[0];
 await assert.rejects(withdraw(u,{amountMinor:100,expectedFeeBps:1000},key),e=>e.status===409&&e.publicCode==='WITHDRAWAL_SOURCE_INVALID');
 assert.deepEqual((await pool.query('SELECT * FROM wallets WHERE user_id=$1',[u.id])).rows[0],before);
 assert.equal((await pool.query('SELECT remaining FROM income_lots WHERE id=$1',[lot])).rows[0].remaining,'100');
 for(const table of ['withdrawals','fund_allocations','request_keys'])assert.equal((await pool.query('SELECT count(*) n FROM '+table+' WHERE user_id=$1',[u.id])).rows[0].n,'0',table);
});
