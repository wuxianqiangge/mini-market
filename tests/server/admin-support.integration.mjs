import mockIdentity from '../offline-identity.cjs';
import {acceptLegalFixture} from './legal-fixture.mjs';
import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
process.env.PHONE_AUTH_REQUIRED='false';process.env.CONSUMPTION_POINTS_ENABLED='true';
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:3});
const {pool,transaction}=await import('../../server/src/db.js');
// Exercise every public service operation with the actual restricted production role.
pool.on('connect',db=>{db.query('SET ROLE shop_runtime').catch(e=>{console.error(e.message);});});
const {entry,lockWallets}=await import('../../server/src/money.js');
const {checkout,pay,ship,receipt,cancel,dispute,processDueOrders}=await import('../../server/src/orders.js');
const {accountFunds,correctFunds,setIncomeHold,adminRefundReview,initiateAdminRefund}=await import('../../server/src/adminFunds.js');
const {assertWalletIntegrity}=await import('../../server/src/integrity.js');
const {closureReview,closeAccount}=await import('../../server/src/closureReview.js');
const {myOrders}=await import('../../server/src/history.js');
const {saveControls}=await import('../../server/src/controls.js');const {defaults}=await import('../../server/src/riskPolicy.js');
after(async()=>{await pool.end();await seed.end();});
await seed.query("INSERT INTO order_job_failures(order_id,last_code,retry_at) SELECT id,'isolated-prior-mock',clock_timestamp()+interval '100 years' FROM orders WHERE payment_channel IN ('WECHAT','UNCONFIGURED') AND status IN ('PENDING_PAYMENT','REFUNDING') ON CONFLICT(order_id) DO UPDATE SET retry_at=EXCLUDED.retry_at");
await saveControls(defaults,'isolated-support');
async function person(consumption=0,income=0){const u={id:randomUUID(),nickname:'隔离客服检查'};const db=await seed.connect();try{await db.query('BEGIN');
 await db.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$2,$3,now()-interval '8 days')",[u.id,u.id,u.nickname]);await db.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);
 if(consumption || income){await lockWallets(db,[u.id]);await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,income,external_reference,verified_by,evidence_reference) VALUES($1,$2,'isolated-test-seed',$2,$3,$4,$5,'isolated-test','fixture')",[randomUUID(),u.id,consumption,income,'fixture:'+u.id]);await entry(db,u.id,'isolated-test-seed',u.id,[consumption,0,0,income]);}
 if(income)await db.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$2,'isolated-test-seed',$3,$3,now()-interval '1 day')",[randomUUID(),u.id,income]);
 await acceptLegalFixture(db,u);await db.query('COMMIT');return u;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
async function reserve(b,s,price=100){const id=randomUUID();await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'客服测试','其他',$3,2,'[]')",[id,s.id,price]);return (await checkout(b,{goodId:id,expectedPriceMinor:price},randomUUID())).order.id;}
const state=async id=>(await seed.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
const wallet=async u=>(await seed.query('SELECT * FROM wallets WHERE user_id=$1',[u.id])).rows[0];
const clean=(...users)=>transaction(db=>assertWalletIntegrity(db,users.map(u=>u.id)),true);
async function correction(u,amount,extra={}){const v=await accountFunds(u.id);return {requestId:randomUUID(),amountMinor:amount,reason:'隔离测试核实账务纠正',evidence:'隔离测试实际资金核验',externalReference:'isolated:'+randomUUID(),expectedUserCode:v.userCode,expectedIncomeMinor:v.incomeMinor,fundingVerified:true,...extra};}
async function refund(id){const v=await adminRefundReview(id);return initiateAdminRefund(id,{expectedOrderCode:v.orderCode,expectedStatus:v.status,disputeRevision:v.revision,reason:'隔离核查双方同意原路退款'},'isolated-support');}

test('runtime corrections: cooling, immutable source, concurrent retries and unique evidence',async()=>{
 const u=await person(),b=await correction(u,200);await assert.rejects(correctFunds(u.id,{...b,fundingVerified:false},'isolated-support'),/资金来源/);
 const replies=await Promise.all(Array.from({length:4},()=>correctFunds(u.id,b,'isolated-support')));assert.equal(new Set(replies.map(r=>r.code)).size,1);assert.equal((await wallet(u)).withdrawable,'200');
 assert.equal((await accountFunds(u.id)).lots[0].cooling,true);
 const s=await person(),id=await reserve(u,s);await assert.rejects(pay(u,id,{paymentChoice:'WITHDRAWABLE'}),/解锁|冷静期/);await cancel(u,id);
 await assert.rejects(correctFunds(u.id,{...b,amountMinor:201},'isolated-support'),/不同调整/);
 await assert.rejects(correctFunds(u.id,await correction(u,100,{externalReference:b.externalReference}),'isolated-support'),/凭据编号/);
 await assert.rejects(correctFunds(u.id,await correction(u,-1,{expectedIncomeMinor:'0'}),'isolated-support'),/余额已变化/);
 await correctFunds(u.id,await correction(u,-50),'isolated-support');assert.equal((await wallet(u)).withdrawable,'150');await clean(u,s);
 await assert.rejects(pool.query('UPDATE admin_corrections SET amount=1 WHERE id=$1',[b.requestId]));
 await assert.rejects(seed.query('DELETE FROM admin_corrections WHERE id=$1',[b.requestId]),/immutable|不可|ledger/i);
});
test('runtime account holds block correction and do not bypass original risk hold; closure explains amount',async()=>{
 const u=await person();await correctFunds(u.id,await correction(u,100),'isolated-support');let v=await accountFunds(u.id),l=v.lots[0];
 await setIncomeHold(u.id,l.id,{held:true,expectedHeld:false,expectedUserCode:v.userCode,reason:'隔离检查临时账户冻结'},'isolated-support');
 await assert.rejects(correctFunds(u.id,await correction(u,-1),'isolated-support'),/可扣减收益不足/);
 await setIncomeHold(u.id,l.id,{held:false,expectedHeld:true,expectedUserCode:v.userCode,reason:'隔离核实解除账户冻结'},'isolated-support');
 const review=await closureReview(u.id);assert.equal(review.canClose,false);assert.ok(review.blockers.some(s=>/冷静期收入 1\.00/.test(s)));assert.ok(review.blockers.some(s=>/北京时间/.test(s)));
 await assert.rejects(closeAccount(u.id,{expectedUserCode:v.userCode,expectedAccountVersion:review.accountVersion,identityVerified:true,reason:'隔离测试用户主动注销'},'isolated-support'),e=>e.status===409 && /未结订单、余额/.test(e.message));
 await correctFunds(u.id,await correction(u,-100),'isolated-support');const eligible=await closureReview(u.id);assert.equal(eligible.canClose,true);
 await closeAccount(u.id,{expectedUserCode:v.userCode,expectedAccountVersion:eligible.accountVersion,identityVerified:true,reason:'隔离测试用户主动注销'},'isolated-support');
 await assert.rejects(correctFunds(u.id,await correction(u,100),'isolated-support'),/注销/);
 const risk=await person();await correctFunds(risk.id,await correction(risk,100),'isolated-support');v=await accountFunds(risk.id);l=v.lots[0];
 await seed.query('UPDATE income_lots SET held=true WHERE id=$1',[l.id]);
 await assert.rejects(setIncomeHold(risk.id,l.id,{held:false,expectedHeld:true,expectedUserCode:v.userCode,reason:'不可绕过原始风险冻结'},'isolated-support'),/风险审核/);await clean(risk);
});
test('correction user lock allows wallet owner to acquire the income-lot foreign key without deadlock',async()=>{
 const u=await person(),b=await correction(u,100),blocker=await seed.connect();let work;
 try{
  await blocker.query('BEGIN');await blocker.query("SET LOCAL statement_timeout='2s'");await blocker.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE',[u.id]);
  work=correctFunds(u.id,b,'isolated-support');const checked=work.then(v=>({v}),e=>({e}));
  let waiting=false;for(let i=0;i<50;i++){const r=await seed.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT user_id FROM wallets WHERE user_id=ANY%') waiting");if(r.rows[0].waiting){waiting=true;break;}await new Promise(r=>setTimeout(r,20));}
  assert.equal(waiting,true);await blocker.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$3,'isolated-fk-probe',1,1,now())",[randomUUID(),u.id,randomUUID()]);
  await blocker.query('ROLLBACK');const r=await checked;if(r.e)throw r.e;assert.equal((await wallet(u)).withdrawable,'100');await clean(u);
 }finally{await blocker.query('ROLLBACK');blocker.release();await work?.catch(()=>{});}
});
test('runtime platform refunds waiting and completed sales without complaint, exactly once and original source',async()=>{
 for(const completed of [false,true]){
  const b=await person(100),s=await person(),id=await reserve(b,s);await pay(b,id,{paymentChoice:'CONSUMPTION'});
  if(completed){await ship(s,id,{});await receipt(b,id);await assert.rejects(dispute(b,id,{kind:'complaint',reason:'买家不能直接重开完成订单'}),e=>e.status===409);}
  assert.equal((await adminRefundReview(id)).canRefund,true);const v=await adminRefundReview(id),body={expectedOrderCode:v.orderCode,expectedStatus:v.status,disputeRevision:v.revision,reason:'隔离核查双方同意原路退款'};
  const r=await Promise.all([initiateAdminRefund(id,body,'isolated-support'),initiateAdminRefund(id,body,'isolated-support')]);assert.equal(r[1].alreadyApplied,true);assert.equal((await state(id)).status,'REFUNDING');await clean(b,s);
  await processDueOrders();assert.equal((await state(id)).status,'REFUNDED');assert.equal((await wallet(b)).spendable,'100');assert.equal((await wallet(s)).withdrawable,'0');assert.equal((await wallet(s)).sale_frozen,'0');
  const kinds=(await seed.query('SELECT kind FROM ledger WHERE reference=$1 AND user_id=$2',[id,s.id])).rows.map(r=>r.kind);assert.equal(kinds.filter(k=>k==='sale-settlement-reversed').length,completed?1:0);if(completed)assert.ok(kinds.includes('sale-completed'));await clean(b,s);
 }
});
test('completed refund rejects frozen/used seller funds and stale preview; personal all excludes cancelled',async()=>{
 const b=await person(300),s=await person(),id=await reserve(b,s);await pay(b,id,{paymentChoice:'CONSUMPTION'});await ship(s,id,{});await receipt(b,id);
 let v=await accountFunds(s.id),l=v.lots[0];await setIncomeHold(s.id,l.id,{held:true,expectedHeld:false,expectedUserCode:v.userCode,reason:'隔离检查冻结收益退款'},'isolated-support');
 let quote=await adminRefundReview(id);assert.equal(quote.canRefund,false);assert.equal(quote.shortfallMinor,'100');await assert.rejects(refund(id),/可追回收益不足/);
 await setIncomeHold(s.id,l.id,{held:false,expectedHeld:true,expectedUserCode:v.userCode,reason:'隔离核查解除账户冻结'},'isolated-support');
 quote=await adminRefundReview(id);await assert.rejects(initiateAdminRefund(id,{expectedOrderCode:quote.orderCode,expectedStatus:'DELIVERED',disputeRevision:quote.revision,reason:'隔离检查旧状态不能退款'},'isolated-support'),/状态或确认编号已变化/);
 await correctFunds(s.id,await correction(s,-100),'isolated-support');assert.equal((await adminRefundReview(id)).canRefund,false);
 const cancelled=await reserve(b,s);await cancel(b,cancelled);assert.equal((await myOrders(b,new URLSearchParams('role=buyer&status=all'))).items.some(o=>o.id===cancelled),false);
 assert.equal((await myOrders(b,new URLSearchParams('role=buyer&status=CANCELLED'))).items.some(o=>o.id===cancelled),true);await clean(b,s);
});
test('runtime completed WeChat sale refunds only after successful original-channel receipt',async()=>{
 const {setWechatProviderForTests,prepayWechat,syncWechat,wechatNotification}=await import('../../server/src/wechatOrders.js');
 const previous={...process.env};Object.assign(process.env,{WECHAT_PAY_ENABLED:'true',WECHAT_PAY_PRODUCT_CONFIRMED:'true',WECHAT_APP_ID:mockIdentity.appId,WECHAT_PAY_MCH_ID:mockIdentity.merchant});
 const b=await person(0,50),s=await person(),id=await reserve(b,s);let paid,returned,calls=0;
 const tid=()=> '4200'+BigInt('0x'+randomUUID().replaceAll('-','')).toString();
 setWechatProviderForTests(()=>({
  identity:{appId:process.env.WECHAT_APP_ID,merchantId:process.env.WECHAT_PAY_MCH_ID},
  prepay:async({outTradeNo})=>{const p=(await seed.query('SELECT * FROM wechat_payments WHERE out_trade_no=$1',[outTradeNo])).rows[0];paid={appid:p.appid,mchid:p.mchid,out_trade_no:outTradeNo,trade_type:'JSAPI',trade_state:'SUCCESS',payer:{openid:p.payer_openid},amount:{total:Number(p.amount),currency:'CNY'},transaction_id:tid(),success_time:new Date().toISOString()};return {prepay_id:'isolated'};},
  paymentParameters:()=>({package:'prepay_id=isolated'}),queryOrder:async()=>paid,
  queryRefund:async()=>{if(!returned)throw Object.assign(Error('not found'),{channelCode:'RESOURCE_NOT_EXISTS'});return returned;},
  refund:async({outTradeNo,outRefundNo,amount})=>{calls++;return returned={status:'PROCESSING',mchid:paid.mchid,out_trade_no:outTradeNo,out_refund_no:outRefundNo,transaction_id:paid.transaction_id,refund_id:tid(),success_time:new Date().toISOString(),amount:{total:amount,refund:amount,currency:'CNY'}};},decodeNotification:(_h,raw)=>JSON.parse(raw)
 }));
 try{
  await prepayWechat(b,id,{deduction:'WITHDRAWABLE',expectedOffsetMinor:50});const held=await accountFunds(b.id);assert.equal(held.freeMinor,'0');
  await assert.rejects(correctFunds(b.id,await correction(b,-1),'isolated-support'),/可扣减收益不足/);
  await assert.rejects(setIncomeHold(b.id,held.lots[0].id,{held:true,expectedHeld:false,expectedUserCode:held.userCode,reason:'不能冻结正在抵扣的批次'},'isolated-support'),/付款抵扣/);
  await syncWechat(b,id);await ship(s,id,{});await receipt(b,id);await refund(id);await processDueOrders();assert.equal((await state(id)).status,'REFUNDING');assert.equal(calls,1);await processDueOrders();assert.equal(calls,1);
  returned.status='SUCCESS';await wechatNotification({},JSON.stringify({eventType:'REFUND.SUCCESS',data:returned}),'refund');await wechatNotification({},JSON.stringify({eventType:'REFUND.SUCCESS',data:returned}),'refund');
  assert.equal(returned.amount.refund,50);assert.equal((await state(id)).status,'REFUNDED');assert.equal((await wallet(b)).spendable,'0');assert.equal((await wallet(b)).withdrawable,'50');assert.equal((await wallet(s)).withdrawable,'0');await clean(b,s);
 }finally{setWechatProviderForTests(null);for(const k of ['WECHAT_PAY_ENABLED','WECHAT_PAY_PRODUCT_CONFIRMED','WECHAT_APP_ID','WECHAT_PAY_MCH_ID'])if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
});
