import {acceptLegalFixture} from './legal-fixture.mjs';
import {createCashIncomeFixture} from './cash-income-fixture.mjs';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
process.env.PHONE_AUTH_REQUIRED='false';process.env.CONSUMPTION_POINTS_ENABLED='true';
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:3});
const {pool,transaction}=await import('../../server/src/db.js');
pool.on('connect',db=>{db.query('SET ROLE shop_runtime').catch(e=>console.error(e.message));});
const {saveControls,controls}=await import('../../server/src/controls.js');
const {saveRules,rules}=await import('../../server/src/rules.js');
const {checkout,pay,ship,receipt,cancel,dispute}=await import('../../server/src/orders.js');
const {respondRefund}=await import('../../server/src/refundNegotiation.js');
const {entry,lockWallets}=await import('../../server/src/money.js');
const {withdraw}=await import('../../server/src/trading.js');
const originalControls=await controls(seed),originalRules=await rules(seed);
after(async()=>{try{await saveControls(originalControls,'zero-test-restore');await saveRules(originalRules,'zero-test-restore');}finally{await pool.end();await seed.end();}});
async function person(amount=0){const u={id:randomUUID(),nickname:'零设置隔离测试'};const db=await seed.connect();try{await db.query('BEGIN');
 await db.query('INSERT INTO users(id,openid,nickname) VALUES($1,$2,$3)',[u.id,u.id,u.nickname]);await db.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);
 if(amount){await lockWallets(db,[u.id]);await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,external_reference,verified_by,evidence_reference) VALUES($1,$2,'zero-seed',$2,$3,$4,'isolated-test','fixture')",[randomUUID(),u.id,amount,'zero:'+u.id]);await entry(db,u.id,'zero-seed',u.id,[amount,0,0,0]);}
 await acceptLegalFixture(db,u);await db.query('COMMIT');return u;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
async function reserve(b,s){const good=randomUUID();await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'零设置','其他',100,1,'[]')",[good,s.id]);return (await checkout(b,{goodId:good,expectedPriceMinor:100},randomUUID())).order.id;}
const state=async id=>(await seed.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
const cashIncome=createCashIncomeFixture({pool:seed,transaction,person,reserve,ship,receipt,cancel});
test('zero settings preserve manual actions and disable only automatic deadlines',async()=>{
 const settings={...originalControls,orders_open:true,withdrawals_open:true,settlements_open:true};for(const [k,v] of Object.entries(settings))if(typeof v==='number')settings[k]=0;
 await saveControls(settings,'zero-test');await saveRules({payment_minutes:0,refund_hours:0,receipt_days:0,refund_response_hours:0,lock_scope:'inventory'},'zero-test');
 const b=await person(1000),s=await person(),ids=[];
 for(let i=0;i<3;i++)ids.push(await reserve(b,s));
 assert.equal((await state(ids[0])).payment_expires_at,null);await assert.rejects(reserve(b,s),e=>e.status===429);
 await cancel(b,ids[0]);assert.equal((await state(ids[0])).status,'CANCELLED');
 await pay(b,ids[1],{paymentChoice:'CONSUMPTION'});let o=await state(ids[1]);assert.ok(+o.refund_eligible_at<=Date.now());assert.equal(o.policy.payment_minutes,0);
 await ship(s,ids[1],{});assert.equal((await state(ids[1])).receipt_due_at,null);await receipt(b,ids[1]);
 assert.equal((await state(ids[1])).status,'COMPLETED');const lot=(await seed.query('SELECT unlock_at FROM income_lots WHERE source_reference=$1',[ids[1]])).rows[0];assert.ok(+lot.unlock_at<=Date.now());
 // Keep the original consumption-funded trade/refund fixtures intact. A new
 // seller gives the successful withdrawals independently verified cash sources.
 const cashSeller=await person();await cashIncome(cashSeller,100);
 for(let i=0;i<3;i++){const withdrawal=await withdraw(cashSeller,{amountMinor:1,expectedFeeBps:0},randomUUID());assert.equal(withdrawal.request.feeMinor,0);assert.equal(withdrawal.request.netMinor,1);}
 await assert.rejects(withdraw(cashSeller,{amountMinor:0,expectedFeeBps:0},randomUUID()));
 await pay(b,ids[2],{paymentChoice:'CONSUMPTION'});await dispute(b,ids[2],{kind:'refund',reason:'零时限手动退款'});assert.equal((await state(ids[2])).refund_response_due_at,null);
 // Re-running the production migrator must accept an existing null seller deadline.
 await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../server/src/migrate.js',import.meta.url))],{env:process.env,timeout:60000});
 assert.equal((await state(ids[2])).refund_response_due_at,null);
 await respondRefund(s,ids[2],{action:'agree'});assert.equal((await state(ids[2])).status,'REFUNDING');
 const rejected=await reserve(b,s);await pay(b,rejected,{paymentChoice:'CONSUMPTION'});await dispute(b,rejected,{kind:'refund',reason:'零时限卖家拒绝'});
 await respondRefund(s,rejected,{action:'reject',reason:'已提供核查说明'});assert.equal((await state(rejected)).refund_stage,'platform_review');
 await assert.rejects(saveControls({...settings,withdraw_min:200,withdraw_max:100},'zero-test'),/关系/);
});
