import {acceptLegalFixture} from './legal-fixture.mjs';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated mini_market_integration_test database');
process.env.PHONE_AUTH_REQUIRED='false';process.env.CONSUMPTION_POINTS_ENABLED='true';
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:3});
const {pool,transaction}=await import('../../server/src/db.js');
pool.on('connect',db=>{db.query('SET ROLE shop_runtime').catch(e=>console.error(e.message));});
const {checkout,cancel,pay,processDueOrders}=await import('../../server/src/orders.js');
const {controls,saveControls}=await import('../../server/src/controls.js');
const {entry,lockWallets}=await import('../../server/src/money.js');
const {lockOrder}=await import('../../server/src/orderAccess.js');
const {confirmWechatPayment,prepayWechat,setWechatProviderForTests}=await import('../../server/src/wechatOrders.js');
const {reviewRisk}=await import('../../server/src/risk.js');
const original=await controls(seed);
after(async()=>{try{await saveControls(original,'cancel-guard-restore');}finally{await pool.end();await seed.end();}});
async function policy(p={}){return saveControls({...original,orders_open:true,cancel_limit:3,cancel_window_minutes:30,cancel_block_minutes:30,...p},'cancel-guard-test');}
async function person(){const u={id:randomUUID(),nickname:'取消限制隔离测试'};
 await seed.query('INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$2,$3,clock_timestamp()-interval \'8 days\')',[u.id,u.id,u.nickname]);
 await seed.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);return acceptLegalFixture(pool,u);}
async function fundedPerson(){const u=await person();const db=await seed.connect();try{await db.query('BEGIN');await lockWallets(db,[u.id]);
 await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,external_reference,verified_by,evidence_reference) VALUES($1,$2,'cancel-seed',$2,1000,$3,'isolated-test','fixture')",[randomUUID(),u.id,'cancel:'+u.id]);
 await entry(db,u.id,'cancel-seed',u.id,[1000,0,0,0]);await db.query('COMMIT');return u;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
async function listing(s){const id=randomUUID();await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'取消限制测试','其他',100,1,'[]')",[id,s.id]);return id;}
async function reserve(b,s){return (await checkout(b,{goodId:await listing(s),expectedPriceMinor:100},randomUUID())).order.id;}
const guard=async b=>(await seed.query('SELECT * FROM purchase_cancel_state WHERE user_id=$1',[b.id])).rows[0];
const state=async id=>(await seed.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
const limited=e=>e.status===429 && e.publicCode==='PURCHASE_CANCEL_LIMIT' && Number.isFinite(Date.parse(e.retryAt));

test('third buyer cancellation commits, repeated cancel is idempotent, and checkout/payment are blocked until expiry',async()=>{
 await policy();const b=await fundedPerson(),s=await person(),held=await reserve(b,s);let last;
 for(let i=0;i<3;i++){last=await reserve(b,s);assert.equal(await cancel(b,last),true);}
 const blocked=await guard(b);assert.equal(blocked.consecutive,3);assert.equal(blocked.recent_cancels.length,3);assert.ok(+blocked.blocked_until>Date.now());assert.equal((await state(last)).status,'CANCELLED');
 assert.equal(await cancel(b,last),true);assert.equal((await guard(b)).consecutive,3);
 await assert.rejects(reserve(b,s),limited);await assert.rejects(pay(b,held,{paymentChoice:'CONSUMPTION'}),limited);
 const priorEnabled=process.env.WECHAT_PAY_ENABLED,priorConfirmed=process.env.WECHAT_PAY_PRODUCT_CONFIRMED;
 process.env.WECHAT_PAY_ENABLED='true';process.env.WECHAT_PAY_PRODUCT_CONFIRMED='true';
 setWechatProviderForTests(()=>({}));
 try{await assert.rejects(prepayWechat(b,held),limited);}finally{
  if(priorEnabled===undefined)delete process.env.WECHAT_PAY_ENABLED;else process.env.WECHAT_PAY_ENABLED=priorEnabled;
  if(priorConfirmed===undefined)delete process.env.WECHAT_PAY_PRODUCT_CONFIRMED;else process.env.WECHAT_PAY_PRODUCT_CONFIRMED=priorConfirmed;
 }
 assert.equal((await state(held)).paid_at,null);
 await seed.query("UPDATE purchase_cancel_state SET blocked_until=clock_timestamp()-interval '1 second' WHERE user_id=$1",[b.id]);
 await pay(b,held,{paymentChoice:'CONSUMPTION'});assert.equal((await guard(b)).consecutive,0);assert.equal((await guard(b)).last_cancel_at,null);assert.deepEqual((await guard(b)).recent_cancels,[]);
 await reserve(b,s);
});

test('successful payment breaks a sequence and system expiry/failed closure do not count',async()=>{
 await policy();const b=await fundedPerson(),s=await person();
 for(let i=0;i<2;i++)await cancel(b,await reserve(b,s));
 await pay(b,await reserve(b,s),{paymentChoice:'CONSUMPTION'});assert.equal((await guard(b)).consecutive,0);
 const id=await reserve(b,s);await seed.query("UPDATE orders SET payment_channel='UNCONFIGURED' WHERE id=$1",[id]);
 await assert.rejects(cancel(b,id),e=>e.status===503);assert.equal((await guard(b)).consecutive,0);assert.equal((await state(id)).status,'PENDING_PAYMENT');
 await seed.query("UPDATE orders SET payment_channel='POINTS',payment_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id]);
 const order=await state(id);await processDueOrders();await checkout(b,{goodId:order.good_id,expectedPriceMinor:100},randomUUID());
 assert.equal((await state(id)).status,'CANCELLED');assert.equal((await guard(b)).consecutive,0);
 await cancel(b,await reserve(b,s));assert.equal((await guard(b)).consecutive,1);
});

test('parallel cancellations on different listings serialize without losing counts',async()=>{
 await policy();const b=await person(),s=await person(),ids=[];for(let i=0;i<3;i++)ids.push(await reserve(b,s));
 await Promise.all(ids.map(id=>cancel(b,id)));assert.equal((await guard(b)).consecutive,3);
 assert.equal((await seed.query('SELECT count(*) n FROM purchase_cancel_state WHERE user_id=$1',[b.id])).rows[0].n,'1');
 await assert.rejects(reserve(b,s),limited);
});

test('zero disables enforcement even for an existing block and bounded config rejects excess',async()=>{
 await policy({cancel_limit:1});const b=await person(),s=await person();await cancel(b,await reserve(b,s));
 assert.ok((await guard(b)).blocked_until);
 for(const key of ['cancel_limit','cancel_window_minutes','cancel_block_minutes']){await policy({[key]:0});await cancel(b,await reserve(b,s));}
 for(const patch of [{cancel_limit:101},{cancel_window_minutes:10081},{cancel_block_minutes:10081}])await assert.rejects(policy(patch),e=>e.status===400);
});

test('verified cash success during a block is accounted once, resets the sequence, and preserves block expiry',async()=>{
 await policy();const b=await person(),s=await person(),id=await reserve(b,s);
 const out=randomUUID().replaceAll('-','');
 await seed.query("INSERT INTO wechat_payments(order_id,out_trade_no,appid,mchid,payer_openid,amount) VALUES($1,$2,'cancel-app','cancel-mch',$3,100)",[id,out,b.id]);
 await seed.query("UPDATE orders SET payment_channel='WECHAT',payment_wechat=100 WHERE id=$1",[id]);
 for(let i=0;i<3;i++)await cancel(b,await reserve(b,s));const before=await guard(b);
 const data={appid:'cancel-app',mchid:'cancel-mch',out_trade_no:out,trade_type:'JSAPI',trade_state:'SUCCESS',payer:{openid:b.id},amount:{total:100,currency:'CNY'},transaction_id:'0'.repeat(20)+Date.now(),success_time:new Date().toISOString()};
 const confirm=()=>transaction(async db=>confirmWechatPayment(db,await lockOrder(db,id),data));
 await confirm();await confirm();
 const g=await guard(b);assert.equal(g.consecutive,0);assert.deepEqual(g.recent_cancels,[]);assert.equal(+g.blocked_until,+before.blocked_until);
 const o=await state(id);assert.equal(o.status,'WAITING_DELIVERY');assert.equal(o.risk_hold,true);
 assert.equal((await seed.query('SELECT count(*) n FROM wechat_payment_receipts WHERE order_id=$1',[id])).rows[0].n,'1');
 assert.equal((await seed.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='purchase'",[id])).rows[0].n,'1');
 await assert.rejects(reserve(b,s),e=>e.status===403 && /风险待审核/.test(e.message));
 await reviewRisk(id,'cancel-guard-test','隔离核查已确认真实付款，取消限制应继续生效');
 await assert.rejects(reserve(b,s),limited);
});
