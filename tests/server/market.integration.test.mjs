import mockIdentity from '../offline-identity.cjs';
import {createCashIncomeFixture} from './cash-income-fixture.mjs';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const target=new URL(process.env.DATABASE_URL || 'postgresql:///invalid');
if(target.pathname!=='/mini_market_integration_test')throw new Error('Integration tests require the isolated test database');
// Historical source/refund cases exercise the retired balance type only in this isolated database.
process.env.CONSUMPTION_POINTS_ENABLED='true';
process.env.PHONE_AUTH_REQUIRED='false';
const {pool,transaction}=await import('../../server/src/db.js');
const {recordLegal,legalVersion}=await import('../../server/src/legal.js');
const {entry,lockWallets}=await import('../../server/src/money.js');
const {checkout,pay,ship,receipt,cancel,dispute,resolveDispute,processDueOrders}=await import('../../server/src/orders.js');
const {withdraw,processWithdrawal}=await import('../../server/src/trading.js');
const {balances}=await import('../../server/src/settlements.js');
const {integrityReport}=await import('../../server/src/integrity.js');
const {defaults}=await import('../../server/src/riskPolicy.js');
const {saveControls}=await import('../../server/src/controls.js');
const {reviewRisk}=await import('../../server/src/risk.js');
// Prior runs retain deliberate broken-channel fixtures. Quarantine only those isolated fixtures before this run.
await pool.query("UPDATE order_job_failures SET retry_at=clock_timestamp()+interval '100 years' WHERE order_id IN (SELECT id FROM orders WHERE payment_channel='UNCONFIGURED')");
// Channel mocks are per-run; old interrupted fixtures must not query a different run's transport.
await pool.query("INSERT INTO order_job_failures(order_id,last_code,retry_at) SELECT id,'isolated-prior-mock',clock_timestamp()+interval '100 years' FROM orders WHERE payment_channel='WECHAT' AND status IN ('PENDING_PAYMENT','REFUNDING') ON CONFLICT(order_id) DO UPDATE SET retry_at=EXCLUDED.retry_at");
after(()=>pool.end());
const proof={game:'测试游戏',gameServer:'一区',recipient:'买家账号',description:'已在游戏内交付'};
async function person({consumption=0,income=0,mature=false,young=false,network=''}={}){
 const u={id:randomUUID(),nickname:'测试用户',service_version:legalVersion,privacy_version:legalVersion,adult_declared_at:new Date()};
 await transaction(async db=>{
  await db.query("INSERT INTO users(id,openid,nickname,created_at,last_network_hash) VALUES($1,$2,$3,clock_timestamp()-$4*interval '1 day',$5)",[u.id,u.id,u.nickname,young?0:8,network]);
  await recordLegal(db,u.id,{serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:legalVersion,privacyVersion:legalVersion});
  await db.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);await lockWallets(db,[u.id]);
  if(consumption || income){await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,income,external_reference,verified_by,evidence_reference) VALUES($1,$2,'isolated-test-seed',$2,$3,$4,$5,'isolated-test','fixture')",[randomUUID(),u.id,consumption,income,'fixture:'+u.id]);await entry(db,u.id,'isolated-test-seed',u.id,[consumption,0,0,income]);}
  if(income)await db.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$2,'isolated-test-seed',$3,$3,clock_timestamp()+$4*interval '1 day')",[randomUUID(),u.id,income,mature?-1:3]);
 });return u;
}
async function good(seller,price=1000,stock=1){const id=randomUUID();await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'土拨鼠','其他',$3,$4,'[]')",[id,seller.id,price,stock]);return id;}
async function reserve(buyer,seller,price=1000){const id=await good(seller,price);return (await checkout(buyer,{goodId:id,expectedPriceMinor:price},randomUUID())).order.id;}
async function paid(buyer,seller,choice='CONSUMPTION',price=1000){const id=await reserve(buyer,seller,price);await pay(buyer,id,{paymentChoice:choice});return id;}
const balance=u=>transaction(db=>balances(db,u.id),true);

const cashIncome=createCashIncomeFixture({pool,transaction,person,reserve,ship,receipt,cancel,proof});

test('全额微信付款：隔离渠道与真实数据库资金、状态及退款闭环',async t=>{
 const {setWechatProviderForTests,prepayWechat,syncWechat,wechatNotification}=await import('../../server/src/wechatOrders.js');
 const previous=Object.fromEntries(['WECHAT_PAY_ENABLED','WECHAT_PAY_PRODUCT_CONFIRMED','WECHAT_APP_ID','WECHAT_PAY_MCH_ID'].map(k=>[k,process.env[k]]));
 Object.assign(process.env,{WECHAT_PAY_ENABLED:'true',WECHAT_PAY_PRODUCT_CONFIRMED:'true',WECHAT_APP_ID:mockIdentity.appId,WECHAT_PAY_MCH_ID:mockIdentity.merchant});
 const states=new Map(),refunds=new Map(),cashOrders=[];let serial=0,refundCalls=0,closeUnknown=false,prepayFailure='';
 const transactionId=()=> '4200'+BigInt('0x'+randomUUID().replaceAll('-','')).toString();
 const load=async no=>(await pool.query('SELECT * FROM wechat_payments WHERE out_trade_no=$1',[no])).rows[0];
 const paymentData=async no=>{const p=await load(no);return {appid:p.appid,mchid:p.mchid,out_trade_no:no,trade_type:'JSAPI',trade_state:'SUCCESS',payer:{openid:p.payer_openid},amount:{total:Number(p.amount),currency:'CNY'},transaction_id:transactionId(),success_time:new Date().toISOString()};};
 const transport={
  identity:Object.freeze({appId:process.env.WECHAT_APP_ID,merchantId:process.env.WECHAT_PAY_MCH_ID}),
  prepay:async({outTradeNo,amount})=>{const p=await load(outTradeNo);assert.equal(amount,Number(p.amount));if(prepayFailure)throw Object.assign(Error('prepay rejected'),{status:503,channelCode:prepayFailure});if(!states.has(outTradeNo))states.set(outTradeNo,{...await paymentData(outTradeNo),trade_state:'NOTPAY'});return {prepay_id:'test_prepay_'+outTradeNo};},
  paymentParameters:prepay=>({package:'prepay_id='+prepay}),
  queryOrder:async no=>{if(!states.has(no))throw Object.assign(Error('unknown'),{channelCode:'ORDER_NOT_EXIST'});return states.get(no);},
  closeOrder:async no=>{if(closeUnknown)throw Error('channel timeout');states.get(no).trade_state='CLOSED';return {};},
  queryRefund:async no=>{if(!refunds.has(no))throw Object.assign(Error('not found'),{channelCode:'RESOURCE_NOT_EXISTS'});return refunds.get(no);},
  refund:async({outTradeNo,outRefundNo,amount})=>{refundCalls++;const p=states.get(outTradeNo);const result={status:'PROCESSING',mchid:p.mchid,out_trade_no:outTradeNo,out_refund_no:outRefundNo,transaction_id:p.transaction_id,refund_id:transactionId(),success_time:new Date().toISOString(),amount:{total:amount,refund:amount,currency:'CNY'}};refunds.set(outRefundNo,result);return result;},
  decodeNotification:(_headers,raw)=>JSON.parse(raw), // Crypto adapter is exercised separately with real RSA/AES keys.
 };
 setWechatProviderForTests(()=>transport);await saveControls(defaults,'cash-test');
 async function create(options={},deduction={},price=1000){const b=await person(options),s=await person(),id=await reserve(b,s,price);cashOrders.push({b,s,id});const result=await prepayWechat(b,id,deduction);assert.ok(result.payment.package);const p=(await pool.query('SELECT * FROM wechat_payments WHERE order_id=$1',[id])).rows[0];return {b,s,id,p};}
 async function status(id){return (await pool.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];}
 const success=p=>{states.get(p.out_trade_no).trade_state='SUCCESS';return states.get(p.out_trade_no);};
 try{
  await t.test('零积分下单，全额付款只增加卖家冻结；重复并发查单不重复入账',async()=>{
   const {b,s,id,p}=await create();await prepayWechat(b,id);assert.equal((await pool.query('SELECT count(*) n FROM wechat_payments WHERE order_id=$1',[id])).rows[0].n,'1');
   await assert.rejects(pay(b,id,{paymentChoice:'CONSUMPTION'}),/不能改扣积分/);
   success(p);await Promise.all(Array.from({length:6},()=>syncWechat(b,id)));assert.equal((await status(id)).status,'WAITING_DELIVERY');
   const wallets=(await pool.query('SELECT * FROM wallets WHERE user_id=ANY($1::uuid[])',[[b.id,s.id]])).rows;
   assert.equal(wallets.find(w=>w.user_id===b.id).spendable,'0');assert.equal(wallets.find(w=>w.user_id===s.id).sale_frozen,'1000');
   assert.equal((await pool.query('SELECT count(*) n FROM ledger WHERE reference=$1',[id])).rows[0].n,'3');assert.equal((await integrityReport()).internalOk,true);
   await ship(s,id,proof);await receipt(b,id);assert.equal((await balance(s)).trading,0);assert.equal((await balance(s)).eligible,0);
  });
  await t.test('错误金额、买家及商户通知不入账；合法通知重复到达只记一次',async()=>{
   const {b,id,p}=await create(),data=success(p);const send=data=>wechatNotification({},JSON.stringify({eventType:'TRANSACTION.SUCCESS',data}),'payment');
   await assert.rejects(send({...data,amount:{total:1,currency:'CNY'}}),/不一致/);await assert.rejects(send({...data,payer:{openid:'other'}}),/不一致/);await assert.rejects(send({...data,mchid:'wrong'}),/商户不匹配/);
   assert.equal((await status(id)).status,'PENDING_PAYMENT');assert.equal((await pool.query('SELECT count(*) n FROM ledger WHERE reference=$1',[id])).rows[0].n,'0');
   await send(data);await send(data);assert.equal((await pool.query('SELECT count(*) n FROM wechat_payment_receipts WHERE order_id=$1',[id])).rows[0].n,'1');assert.equal((await syncWechat(b,id)).ok,true);
  });
  await t.test('取消前查到已支付时登记到账且不释放库存；未知关单保持锁定',async()=>{
   const x=await create();success(x.p);assert.equal(await cancel(x.b,x.id),false);assert.equal((await status(x.id)).status,'WAITING_DELIVERY');
   assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[(await status(x.id)).good_id])).rows[0].stock,0);
   const y=await create();closeUnknown=true;await assert.rejects(cancel(y.b,y.id),/timeout/);assert.equal((await status(y.id)).status,'PENDING_PAYMENT');
   closeUnknown=false;assert.equal(await cancel(y.b,y.id),true);assert.equal(await cancel(y.b,y.id),true);assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[(await status(y.id)).good_id])).rows[0].stock,1);
  });
  await t.test('微信退款处理中不解冻、不返回消费积分；确认成功才完成且重复通知幂等',async()=>{
   const {b,s,id,p}=await create();success(p);await syncWechat(b,id);await dispute(b,id,{kind:'complaint',reason:'测试原路退款'});await resolveDispute(id,'refund','核查后退款','cash-test');
   const before=refundCalls;await processDueOrders();assert.equal((await status(id)).status,'REFUNDING');assert.equal(refundCalls,before+1);assert.equal((await pool.query('SELECT sale_frozen FROM wallets WHERE user_id=$1',[s.id])).rows[0].sale_frozen,'1000');
   await processDueOrders();assert.equal(refundCalls,before+1);
   const result=refunds.get(id.replaceAll('-',''));result.status='SUCCESS';
   const raw=JSON.stringify({eventType:'REFUND.SUCCESS',data:result});await wechatNotification({},raw,'refund');await wechatNotification({},raw,'refund');await processDueOrders();
   assert.equal((await status(id)).status,'REFUNDED');assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[b.id])).rows[0].spendable,'0');assert.equal((await pool.query('SELECT sale_frozen FROM wallets WHERE user_id=$1',[s.id])).rows[0].sale_frozen,'0');
   assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='wechat-order-refunded'",[id])).rows[0].n,'1');const report=await integrityReport();assert.equal(report.internalOk,true);assert.equal(report.platform.difference,'0');
  });
  await t.test('卖家同意的微信退款沿用原渠道，重复决定不重复退款',async()=>{
   const {respondRefund}=await import('../../server/src/refundNegotiation.js');const {b,s,id,p}=await create();success(p);await syncWechat(b,id);
   await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE orders SET refund_eligible_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[id]);});
   await dispute(b,id,{kind:'refund',reason:'尚未发货协商退款'});await Promise.all([respondRefund(s,id,{action:'agree'}),respondRefund(s,id,{action:'agree'})]);const before=refundCalls;
   await processDueOrders();await processDueOrders();assert.equal(refundCalls,before+1);assert.equal((await status(id)).status,'REFUNDING');
   const result=refunds.get(id.replaceAll('-',''));result.status='SUCCESS';await wechatNotification({},JSON.stringify({eventType:'REFUND.SUCCESS',data:result}),'refund');
   assert.equal((await status(id)).status,'REFUNDED');assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[b.id])).rows[0].spendable,'0');
  });
  await t.test('暂停后已到账的钱仍记录并加风险冻结，禁止新发起付款',async()=>{
   const {b,id,p}=await create();success(p);await saveControls({...defaults,orders_open:false},'cash-test');
   try{await syncWechat(b,id);assert.equal((await status(id)).risk_hold,true);const x=await person();await assert.rejects(prepayWechat(x,id));}finally{await saveControls(defaults,'cash-test');}
  });
  await t.test('消费积分抵扣锁定可用额，其他订单不能重复扣除；关单才释放',async()=>{
   const {b,s,id,p}=await create({consumption:600},{deduction:'CONSUMPTION',expectedOffsetMinor:600});assert.equal(p.amount,'400');assert.equal(p.consumption_offset,'600');
   const {snapshot}=await import('../../server/src/snapshot.js');let view=await snapshot(b);assert.equal(view.wallet.spendablePoints,0);assert.equal(view.wallet.paymentHeldPoints,600);assert.equal(view.wallet.totalPoints,600);
   const other=await reserve(b,s,500);await assert.rejects(pay(b,other,{paymentChoice:'CONSUMPTION'}),/余额不足|冻结积分异常/);await cancel(b,other);
   await assert.rejects(prepayWechat(b,id,{deduction:'NONE',expectedOffsetMinor:0}),/锁定付款金额/);
   assert.equal(await cancel(b,id),true);view=await snapshot(b);assert.equal(view.wallet.spendablePoints,600);assert.equal(view.wallet.paymentHeldPoints,0);
  });
  await t.test('消费积分抵扣加微信补差，重复回调只扣一次，退款分别退回原渠道',async()=>{
   const {b,s,id,p}=await create({consumption:600},{deduction:'CONSUMPTION',expectedOffsetMinor:600});success(p);await syncWechat(b,id);await syncWechat(b,id);
   assert.equal((await status(id)).payment_wechat,'400');assert.equal((await status(id)).payment_spendable,'1000');assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[b.id])).rows[0].spendable,'0');
   await dispute(b,id,{kind:'complaint',reason:'抵扣原路退款'});await resolveDispute(id,'refund','核实','cash-test');await processDueOrders();const result=refunds.get(id.replaceAll('-',''));assert.equal(result.amount.refund,400);result.status='SUCCESS';await wechatNotification({},JSON.stringify({eventType:'REFUND.SUCCESS',data:result}),'refund');
   assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[b.id])).rows[0].spendable,'600');assert.equal((await pool.query('SELECT sale_frozen FROM wallets WHERE user_id=$1',[s.id])).rows[0].sale_frozen,'0');assert.equal((await integrityReport()).internalOk,true);
  });
  await t.test('收入积分抵扣占用精确批次，不可重复消费或提现；退款保留原解冻时间',async()=>{
   const {b,id,p}=await create({income:1500,mature:true},{deduction:'WITHDRAWABLE',expectedOffsetMinor:1500},2000);
   const unlock=(await pool.query('SELECT unlock_at FROM income_lots WHERE user_id=$1',[b.id])).rows[0].unlock_at.toISOString();assert.equal(p.amount,'500');assert.equal((await balance(b)).eligible,0);
   await assert.rejects(pool.query('UPDATE income_lots SET remaining=0 WHERE user_id=$1',[b.id]),/reserved points cannot be spent twice/);
   await assert.rejects(withdraw(b,{amountMinor:1000},randomUUID()),/不足|占用/);
   success(p);await syncWechat(b,id);assert.equal((await status(id)).payment_withdrawable,'1500');assert.equal((await pool.query('SELECT withdrawable FROM wallets WHERE user_id=$1',[b.id])).rows[0].withdrawable,'0');
   await dispute(b,id,{kind:'complaint',reason:'收入抵扣原路退款'});await resolveDispute(id,'refund','核实','cash-test');await processDueOrders();const result=refunds.get(id.replaceAll('-',''));result.status='SUCCESS';await wechatNotification({},JSON.stringify({eventType:'REFUND.SUCCESS',data:result}),'refund');
   assert.equal((await balance(b)).eligible,1500);assert.equal((await pool.query('SELECT unlock_at FROM income_lots WHERE user_id=$1',[b.id])).rows[0].unlock_at.toISOString(),unlock);assert.equal((await integrityReport()).internalOk,true);
  });
  await t.test('同一积分余额并发抵扣两笔订单时只能锁定一次，金额变化拒绝继续支付',async()=>{
   const b=await person({consumption:600}),s=await person(),ids=[await reserve(b,s),await reserve(b,s)];for(const id of ids)cashOrders.push({b,s,id});
   const results=await Promise.allSettled(ids.map(id=>prepayWechat(b,id,{deduction:'CONSUMPTION',expectedOffsetMinor:600})));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.match(results.find(r=>r.status==='rejected').reason.message,/余额已变化/);
   const holds=(await pool.query('SELECT coalesce(sum(consumption_offset),0) amount FROM active_wechat_offsets WHERE user_id=$1',[b.id])).rows[0];assert.equal(holds.amount,'600');
   for(const id of ids)await cancel(b,id);
  });
  await t.test('渠道明确拒绝预支付时可查单后取消并释放抵扣，不能重启已拒绝尝试',async()=>{
   const b=await person({consumption:600}),s=await person(),id=await reserve(b,s);cashOrders.push({b,s,id});prepayFailure='NO_AUTH';
   try{await assert.rejects(prepayWechat(b,id,{deduction:'CONSUMPTION',expectedOffsetMinor:600}),/prepay rejected/);}finally{prepayFailure='';}
   assert.equal((await pool.query('SELECT prepay_rejected FROM wechat_payments WHERE order_id=$1',[id])).rows[0].prepay_rejected,true);
   await assert.rejects(prepayWechat(b,id),/已被渠道拒绝/);assert.equal(await cancel(b,id),true);
   const {snapshot}=await import('../../server/src/snapshot.js');assert.equal((await snapshot(b)).wallet.spendablePoints,600);
  });
  await t.test('数据库拒绝单独插入收款凭据伪造资金来源',async()=>{
   const {id,p}=await create();await assert.rejects(pool.query('INSERT INTO wechat_payment_receipts(order_id,transaction_id,amount,success_at,proof_hash) VALUES($1,$2,$3,now(),$4)',[id,transactionId(),p.amount,'forged']),/does not match paid order/);
   assert.equal((await pool.query('SELECT count(*) n FROM wechat_payment_receipts WHERE order_id=$1',[id])).rows[0].n,'0');
  });
 }finally{
  closeUnknown=false;await saveControls(defaults,'cash-test');
  for(const x of cashOrders)if((await status(x.id)).status==='PENDING_PAYMENT'){const p=(await pool.query('SELECT * FROM wechat_payments WHERE order_id=$1',[x.id])).rows[0];if(p && states.has(p.out_trade_no))states.get(p.out_trade_no).trade_state='CLOSED';await cancel(x.b,x.id);}
  for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
 }
});

test('数据库提交时拒绝直接加余额和伪造来源流水，应用无权登记积分来源',async()=>{
 const u=await person({consumption:3000});
 await assert.rejects(pool.query('UPDATE wallets SET spendable=spendable+100 WHERE user_id=$1',[u.id]),/immutable ledger/);
 await assert.rejects(transaction(db=>entry(db,u.id,'forged-credit',randomUUID(),[100,0,0,0])),/verified business source/);
 assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[u.id])).rows[0].spendable,'3000');
 assert.equal((await pool.query("SELECT has_table_privilege('shop_runtime','point_sources','INSERT') allowed")).rows[0].allowed,false);
});

test('提现原始金额、手续费及收款用户不能事后修改',async()=>{
 const u=await person(),other=await person();await cashIncome(u,3000);
 const w=(await withdraw(u,{amountMinor:1000},randomUUID())).request;
 await assert.rejects(pool.query('UPDATE withdrawals SET fee=100,net=900 WHERE id=$1',[w.id]),/terms are immutable/);
 await assert.rejects(pool.query('UPDATE withdrawals SET user_id=$2 WHERE id=$1',[w.id,other.id]),/terms are immutable/);
 await processWithdrawal(w.id,'rejected','核查后取消测试申请','isolated-test');
 assert.equal((await balance(u)).eligible,3000);
});

test('费率修改只影响新提现，过期确认被拒绝，历史费率不能改写',async()=>{
 const u=await person();await cashIncome(u,10000);
 const first=(await withdraw(u,{amountMinor:1000,expectedFeeBps:1500},randomUUID())).request;
 await saveControls({...defaults,withdraw_fee_bps:500},'fee-test');
 try{
  await assert.rejects(withdraw(u,{amountMinor:1000,expectedFeeBps:1500},randomUUID()),/手续费已调整/);
  const second=(await withdraw(u,{amountMinor:1000,expectedFeeBps:500},randomUUID())).request;
  assert.equal(second.feeMinor,50);assert.equal(second.netMinor,950);
  const old=(await pool.query('SELECT fee,fee_bps FROM withdrawals WHERE id=$1',[first.id])).rows[0];assert.equal(old.fee,'150');assert.equal(old.fee_bps,1500);
  await assert.rejects(pool.query('UPDATE withdrawals SET fee_bps=500,fee=50,net=950 WHERE id=$1',[first.id]),/terms are immutable/);
  assert.equal((await integrityReport()).internalOk,true);
 }finally{await saveControls(defaults,'fee-test');}
});

test('恢复按钮只恢复三类业务，保留费率和额度；拒绝过期的恢复确认',async()=>{
 const {emergencyPause,emergencyResume,controls}=await import('../../server/src/controls.js');
 const original=await transaction(db=>controls(db),true);
 try{
  await saveControls({...defaults,withdraw_fee_bps:750},'restore-test');await emergencyPause({confirm:true,reason:'核查测试'},'restore-test');
  const expected={orders_open:false,withdrawals_open:false,settlements_open:false};
  const restored=await emergencyResume({confirm:true,reason:'已核对恢复',expected},'restore-test');
  assert.equal(restored.orders_open,true);assert.equal(restored.withdrawals_open,true);assert.equal(restored.settlements_open,true);assert.equal(restored.withdraw_fee_bps,750);
  await assert.rejects(emergencyResume({confirm:true,reason:'过期页面再次确认',expected},'restore-test'),/状态已变化/);
 }finally{await saveControls(original,'restore-test');}
});

test('数据库拒绝已付款订单只给卖家记账而没有买家扣款',async()=>{
 const b=await person({consumption:2000}),s=await person(),id=await reserve(b,s);
 const {transition}=await import('../../server/src/orderStateMachine.js');
 await assert.rejects(transaction(async db=>{
  const order=(await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
  await entry(db,s.id,'sale-reserved',id,[0,1000,0,0]);
  await transition(db,order,'WAITING_DELIVERY',{id:b.id,role:'buyer'},'paid','simulated incomplete payment',{payment_spendable:1000,payment_withdrawable:0,payment_choice:'CONSUMPTION',paid_at:new Date(),ship_due_at:new Date(Date.now()+43200000),refund_eligible_at:new Date(Date.now()+43200000)});
 }),/purchase ledger required|missing balanced ledger entries/);
 await assert.rejects(transaction(async db=>{
  const order=(await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
  await entry(db,b.id,'purchase',id,[-1000,0,0,0]);
  await transition(db,order,'WAITING_DELIVERY',{id:b.id,role:'buyer'},'paid','simulated missing seller credit',{payment_spendable:1000,payment_withdrawable:0,payment_choice:'CONSUMPTION',paid_at:new Date(),ship_due_at:new Date(Date.now()+43200000),refund_eligible_at:new Date(Date.now()+43200000)});
 }),/missing balanced ledger entries/);
 assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'PENDING_PAYMENT');
 await cancel(b,id);
});

test('数据库拒绝已付款但付款方式为空，不能利用SQL空值绕过约束',async()=>{
 const b=await person({consumption:2000}),s=await person(),id=await reserve(b,s);
 const {transition}=await import('../../server/src/orderStateMachine.js');
 try{await assert.rejects(transaction(async db=>{
  const order=(await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
  await lockWallets(db,[b.id,s.id]);await entry(db,b.id,'purchase',id,[-1000,0,0,0]);await entry(db,s.id,'sale-reserved',id,[0,1000,0,0]);
  await transition(db,order,'WAITING_DELIVERY',{id:b.id,role:'buyer'},'paid','NULL payment method constraint check',{payment_spendable:1000,payment_withdrawable:0,payment_choice:null,paid_at:new Date()});
  await db.query('SET CONSTRAINTS ALL IMMEDIATE');throw Error('INVALID_WAS_ACCEPTED_ROLLBACK');
 }),/orders_payment_choice_check/);}finally{await cancel(b,id);}
});

test('平台总量守恒，来源账即使伪造钱包和流水同时增加也能发现',async()=>{
 const {businessLedgerIssues,platformAccounting}=await import('../../server/src/platformAccounting.js');const u=await person({consumption:2000});
 const before=await integrityReport();assert.equal(before.platform.difference,'0');assert.equal(before.platform.ok,true);
 await assert.rejects(transaction(async db=>{
  // Corruption simulation is confined to this test transaction, then rolled back.
  await db.query('SET LOCAL session_replication_role=replica');
  await db.query('UPDATE wallets SET spendable=spendable+111 WHERE user_id=$1',[u.id]);
  await db.query("INSERT INTO ledger(user_id,kind,reference,spendable_delta) VALUES($1,'forged-mint',$2,111)",[u.id,randomUUID()]);
  const report=await platformAccounting(db);assert.equal(report.difference,'111');assert.equal(report.ledgerDifference,'0');
  const issues=await businessLedgerIssues(db,[u.id]);assert.ok(issues.rows.some(row=>row.kind==='forged-mint' && row.issue==='unverified-entry'));
  throw new Error('rollback-corruption-fixture');
 }),/rollback-corruption-fixture/);
 assert.equal((await integrityReport()).internalOk,true);
});

test('攻击模拟：并发不同请求号提现不能透支，重复驳回只退一次',async()=>{
 const u=await person();await cashIncome(u,2000);
 const attempts=await Promise.allSettled(Array.from({length:12},()=>withdraw(u,{amountMinor:1000},randomUUID())));
 const successful=attempts.filter(r=>r.status==='fulfilled').map(r=>r.value.request.id);assert.equal(successful.length,2);
 let wallet=(await pool.query('SELECT * FROM wallets WHERE user_id=$1',[u.id])).rows[0];assert.equal(wallet.withdrawable,'0');assert.equal(wallet.withdrawal_frozen,'2000');
 const first=successful[0];await Promise.all(Array.from({length:8},()=>processWithdrawal(first,'rejected','拒绝并退回','security-test')));
 wallet=(await pool.query('SELECT * FROM wallets WHERE user_id=$1',[u.id])).rows[0];assert.equal(wallet.withdrawable,'1000');assert.equal(wallet.withdrawal_frozen,'1000');
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='withdrawal-rejected'",[first])).rows[0].n,'1');assert.equal((await balance(u)).eligible,1000);
 for(const value of [-1000,0,0.1,Number.MAX_SAFE_INTEGER])await assert.rejects(withdraw(u,{amountMinor:value},randomUUID()));
});

test('攻击模拟：篡改价格或付款额、越权付款和并发退款均不能增加总积分',async()=>{
 const b=await person({consumption:4000}),s=await person(),other=await person(),gid=await good(s);
 const total=async()=>BigInt((await pool.query('SELECT sum(spendable+sale_frozen+withdrawal_frozen+withdrawable)::text total FROM wallets WHERE user_id=ANY($1::uuid[])',[[b.id,s.id]])).rows[0].total);
 const initial=await total();await assert.rejects(checkout(b,{goodId:gid,expectedPriceMinor:1},randomUUID()),/价格/);
 const id=(await checkout(b,{goodId:gid,expectedPriceMinor:1000},randomUUID())).order.id;
 await assert.rejects(pay(other,id,{paymentChoice:'CONSUMPTION'}),/无权/);
 await pay(b,id,{paymentChoice:'CONSUMPTION',amountMinor:1,priceMinor:1,userId:s.id});
 assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[b.id])).rows[0].spendable,'3000');assert.equal(await total(),initial);
 await dispute(b,id,{kind:'complaint',reason:'重复退款攻击验证'});
 await Promise.all(Array.from({length:5},()=>resolveDispute(id,'refund','核实退款','security-test')));
 await Promise.all([processDueOrders(),processDueOrders()]);
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='purchase-refunded'",[id])).rows[0].n,'1');
 assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[b.id])).rows[0].spendable,'4000');assert.equal(await total(),initial);assert.equal((await integrityReport()).internalOk,true);
});

test('紧急暂停原子关闭三类资金业务并保留其他设置、记录操作人',async()=>{
 const {emergencyPause}=await import('../../server/src/controls.js');
 const original=(await pool.query('SELECT settings FROM platform_controls WHERE id=1')).rows[0].settings;
 await assert.rejects(emergencyPause({confirm:false,reason:'验证'},'security-test'));
 try{const next=await emergencyPause({confirm:true,reason:'安全演练'},'security-test');assert.equal(next.orders_open,false);assert.equal(next.withdrawals_open,false);assert.equal(next.settlements_open,false);assert.equal(next.cooling_days,original.cooling_days);
 const audit=(await pool.query("SELECT actor,details FROM platform_audit WHERE action='emergency-pause' ORDER BY id DESC LIMIT 1")).rows[0];assert.equal(audit.actor,'security-test');assert.equal(audit.details.reason,'安全演练');
 }finally{await saveControls({...defaults,...original},'security-test');}
});

test('风险冻结收入不能用于积分付款；后台区分已到期、冷静期和冻结收入',async()=>{
 const buyer=await person({income:3000,mature:true}),seller=await person(),gid=await good(seller);
 await pool.query('UPDATE income_lots SET held=true WHERE user_id=$1',[buyer.id]);
 const reservation=await checkout(buyer,{goodId:gid,expectedPriceMinor:1000},randomUUID());
 await assert.rejects(pay(buyer,reservation.order.id,{paymentChoice:'WITHDRAWABLE'}),/不足|冻结/);
 await cancel(buyer,reservation.order.id);
 assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[gid])).rows[0].stock,1);
 const {adminUsers}=await import('../../server/src/operations.js');
 let user=(await adminUsers(new URLSearchParams({search:buyer.id}),'isolated-admin')).items[0];
 assert.deepEqual(user.incomeMinor,{eligible:'0',cooling:'0',held:'3000'});
 await pool.query('UPDATE income_lots SET held=false WHERE user_id=$1',[buyer.id]);
 user=(await adminUsers(new URLSearchParams({search:buyer.id}),'isolated-admin')).items[0];
 assert.deepEqual(user.incomeMinor,{eligible:'3000',cooling:'0',held:'0'});
 const coolingUser=await person({income:3000});
 user=(await adminUsers(new URLSearchParams({search:coolingUser.id}),'isolated-admin')).items[0];
 assert.deepEqual(user.incomeMinor,{eligible:'0',cooling:'3000',held:'0'});
});

test('所有类目可用消费积分；无截图交付；只有订单买家确认；重复确认不重复结算',async()=>{
 const buyer=await person({consumption:5000}),seller=await person(),stranger=await person();
 const id=await reserve(buyer,seller);
 await assert.rejects(ship(seller,id,proof),/已支付/);
 await pay(buyer,id,{paymentChoice:'CONSUMPTION'});await pay(buyer,id,{paymentChoice:'CONSUMPTION'});
 await ship(seller,id,proof);
 await assert.rejects(receipt(seller,id),/买家/);await assert.rejects(receipt(stranger,id),/无权/);
 await receipt(buyer,id);await receipt(buyer,id);
 assert.deepEqual(await balance(seller),{trading:0,eligible:0,held:0,cooling:1000});
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='sale-completed'",[id])).rows[0].n,'1');
 assert.deepEqual((await pool.query('SELECT images FROM delivery_evidence WHERE order_id=$1',[id])).rows[0].images,[]);
});
test('冷静期不可购买或提现；到期资金退款恢复原来源与原解冻日期',async()=>{
 const buyer=await person({income:3000}),seller=await person();
 await assert.rejects(withdraw(buyer,{amountMinor:1000},randomUUID()),/冷静期/);
 const blocked=await reserve(buyer,seller);await assert.rejects(pay(buyer,blocked,{paymentChoice:'WITHDRAWABLE'}));await cancel(buyer,blocked);
 await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE income_lots SET unlock_at=clock_timestamp()-interval '1 day' WHERE user_id=$1",[buyer.id]);});
 const original=(await pool.query('SELECT unlock_at FROM income_lots WHERE user_id=$1',[buyer.id])).rows[0].unlock_at.toISOString();
 const id=await paid(buyer,seller,'WITHDRAWABLE');assert.deepEqual(await balance(buyer),{trading:2000,eligible:2000,held:0,cooling:0});
 await dispute(buyer,id,{kind:'complaint',reason:'交付问题'});await resolveDispute(id,'refund','核查退款','admin-test');
 let run=await processDueOrders();assert.equal(run.failed,0);
 await processDueOrders();assert.deepEqual(await balance(buyer),{trading:3000,eligible:3000,held:0,cooling:0});
 assert.equal((await pool.query('SELECT unlock_at FROM income_lots WHERE user_id=$1',[buyer.id])).rows[0].unlock_at.toISOString(),original);
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='purchase-refunded'",[id])).rows[0].n,'1');
});
test('仅使用已到期收入，冷静期资金保持不动',async()=>{
 const buyer=await person({income:2000,mature:true}),seller=await person();
 await transaction(async db=>{await lockWallets(db,[buyer.id]);await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,income,external_reference,verified_by,evidence_reference) VALUES($1,$2,'isolated-test-add',$3,1000,$4,'isolated-test','fixture')",[randomUUID(),buyer.id,seller.id,'fixture-add:'+seller.id]);await entry(db,buyer.id,'isolated-test-add',seller.id,[0,0,0,1000]);await db.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$3,'isolated-test-add',1000,1000,clock_timestamp()+interval '3 days')",[randomUUID(),buyer.id,seller.id]);});
 await paid(buyer,seller,'WITHDRAWABLE');assert.deepEqual(await balance(buyer),{trading:1000,eligible:1000,held:0,cooling:1000});
});
test('一只库存并发仅成功一笔订单；三只库存允许三个不同买家占用',async()=>{
 const seller=await person(),buyers=await Promise.all([1,2,3].map(()=>person({consumption:3000})));
 const one=await good(seller);let r=await Promise.allSettled(buyers.slice(0,2).map(b=>checkout(b,{goodId:one,expectedPriceMinor:1000},randomUUID())));assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
 const three=await good(seller,1000,3);r=await Promise.allSettled(buyers.map(b=>checkout(b,{goodId:three,expectedPriceMinor:1000},randomUUID())));assert.equal(r.filter(x=>x.status==='fulfilled').length,3);
 const id=r[0].value.order.id;await Promise.all([pay(buyers[0],id,{paymentChoice:'CONSUMPTION'}),pay(buyers[0],id,{paymentChoice:'CONSUMPTION'})]);assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='purchase'",[id])).rows[0].n,'1');
});
test('取消及未支付超时先核对渠道；并发重复取消只归还一只库存，已取消不可支付',async()=>{
 const buyer=await person({consumption:3000}),seller=await person(),stranger=await person();
 const id=await reserve(buyer,seller);
 await assert.rejects(cancel(seller,id),/买家/);await assert.rejects(cancel(stranger,id),/无权/);
 await Promise.all([cancel(buyer,id),cancel(buyer,id)]);
 const cancelled=(await pool.query('SELECT status,good_id FROM orders WHERE id=$1',[id])).rows[0];
 assert.equal(cancelled.status,'CANCELLED');assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[cancelled.good_id])).rows[0].stock,1);
 assert.equal((await pool.query('SELECT count(*) n FROM payment_checks WHERE order_id=$1',[id])).rows[0].n,'1');
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='purchase'",[id])).rows[0].n,'0');
 await assert.rejects(pay(buyer,id,{paymentChoice:'CONSUMPTION'}),/关闭/);
 const expired=await reserve(buyer,seller);
 await pool.query("UPDATE orders SET payment_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired]);
 assert.equal((await processDueOrders()).failed,0);
 assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[expired])).rows[0].status,'CANCELLED');
});
test('同网络仅提示；第五笔同双方交易在付款前冻结，风险双方不能继续交易或发货',async()=>{
 const buyer=await person({consumption:10000,network:'shared'}),seller=await person({network:'shared'});
 for(let i=0;i<4;i++){const id=await paid(buyer,seller);await ship(seller,id,proof);assert.equal((await pool.query('SELECT risk_hold FROM orders WHERE id=$1',[id])).rows[0].risk_hold,false);await receipt(buyer,id);}
 const last=await reserve(buyer,seller);assert.equal((await pool.query('SELECT risk_hold FROM orders WHERE id=$1',[last])).rows[0].risk_hold,true);
 await assert.rejects(pay(buyer,last,{paymentChoice:'CONSUMPTION'}),/审核|风险/);await assert.rejects(ship(seller,last,proof),/审核|风险/);await assert.rejects(withdraw(seller,{amountMinor:1000},randomUUID()),/审核|风险/);
 await processDueOrders();assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[last])).rows[0].status,'PENDING_PAYMENT');
 await reviewRisk(last,'admin-test','核查交付记录后通过');await pay(buyer,last,{paymentChoice:'CONSUMPTION'});await ship(seller,last,proof);await receipt(buyer,last);
});

test('新用户单笔限额在服务端执行',async()=>{
 const buyer=await person({consumption:40000,young:true}),seller=await person();
 await assert.rejects(reserve(buyer,seller,10001),/限额/);
});
test('昨日预留今日支付仍计入今日额度，不能跨午夜绕过日限额',async()=>{
 // Isolate daily quota from the separately verified new-account high-value risk signal.
 await saveControls({...defaults,new_trade_max:20000},'daily-boundary-test');
 try{const buyer=await person({consumption:60000,young:true}),seller=await person();
 for(let i=0;i<3;i++){const id=await reserve(buyer,seller,10000);await pool.query("UPDATE orders SET created_at=(date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')-interval '1 minute' WHERE id=$1",[id]);await pay(buyer,id,{paymentChoice:'CONSUMPTION'});}
 await assert.rejects(reserve(buyer,seller,1),/每日/);
 }finally{await saveControls(defaults,'daily-boundary-test');}
});

test('后台提现最低值可设0或1，默认规则可恢复',async()=>{
 try{
  assert.equal((await saveControls({...defaults,withdraw_min:0},'admin-test')).withdraw_min,0);
  assert.equal((await saveControls({...defaults,withdraw_min:1},'admin-test')).withdraw_min,1);
 }finally{await saveControls(defaults,'admin-test');}
});
test('提现仅使用成熟收入；15%费用；驳回原路退回；每日最多两次',async()=>{
 const u=await person();await cashIncome(u,60000);await assert.rejects(withdraw(u,{amountMinor:20001},randomUUID()),/单笔/);
 const first=await withdraw(u,{amountMinor:1000},randomUUID());assert.equal(first.request.feeMinor,150);assert.equal(first.request.netMinor,850);
 await processWithdrawal(first.request.id,'rejected','驳回测试','admin-test');assert.equal((await balance(u)).eligible,60000);
 await withdraw(u,{amountMinor:1000},randomUUID());await assert.rejects(withdraw(u,{amountMinor:1000},randomUUID()),/次数/);
});
test('收入来源、解冻日期、积分流水不可篡改',async()=>{
 const u=await person({income:1000});await assert.rejects(pool.query("UPDATE income_lots SET unlock_at=clock_timestamp() WHERE user_id=$1",[u.id]),/immutable/);
 await assert.rejects(pool.query('UPDATE ledger SET withdrawable_delta=9999 WHERE user_id=$1',[u.id]),/append-only/);
});
test('无表单确认交付；投诉后即使收货期限到期也冻结且不能确认或结算',async()=>{
 const buyer=await person({consumption:3000}),seller=await person();
 const id=await paid(buyer,seller);await ship(seller,id,{});await ship(seller,id,{});
 await pool.query("UPDATE orders SET receipt_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id]);
 await dispute(buyer,id,{kind:'complaint',reason:'商品存在问题'});
 assert.equal((await processDueOrders()).failed,0);assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'DISPUTED');
 await assert.rejects(receipt(buyer,id),/纠纷/);
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='sale-completed'",[id])).rows[0].n,'0');
 await resolveDispute(id,'refund','管理员核查后退款','admin-test');await processDueOrders();
 assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'REFUNDED');
});
test('仅确认交付无投诉仍可到期自动收货，重复任务不会再次结算',async()=>{
 const buyer=await person({consumption:2000}),seller=await person();const id=await paid(buyer,seller);await ship(seller,id,{});
 await pool.query("UPDATE orders SET receipt_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id]);
 await processDueOrders();await processDueOrders();assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'COMPLETED');
 assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='sale-completed'",[id])).rows[0].n,'1');
});
test('后台暂停开关拒绝新增订单，并记录审计',async()=>{
 const buyer=await person({consumption:2000}),seller=await person();await saveControls({...defaults,orders_open:false},'admin-test');
 try{await assert.rejects(reserve(buyer,seller),/暂停/);}finally{await saveControls({...defaults,orders_open:true},'admin-test');}
 assert.equal((await pool.query("SELECT count(*) n FROM platform_audit WHERE action='controls-updated'")).rows[0].n!=='0',true);
});
test('所有余额、订单冻结、提现冻结及来源批次一致',async()=>{const r=await integrityReport();assert.equal(r.internalOk,true,JSON.stringify(r));assert.equal(r.sourceReviewRequired,true);});


test('零库存自动下架，取消自动恢复；手动与管理员下架不会被库存释放或退款绕过',async()=>{
 const {status:listingStatus}=await import('../../server/src/catalog.js');const {adminUnshelf}=await import('../../server/src/operations.js');
 const buyer=await person({consumption:5000}),seller=await person();const g=await good(seller,1000,1);const id=(await checkout(buyer,{goodId:g,expectedPriceMinor:1000},randomUUID())).order.id;
 let row=(await pool.query('SELECT * FROM goods WHERE id=$1',[g])).rows[0];assert.equal(row.status,'off-shelf');assert.equal(row.off_shelf_reason,'out-of-stock');
 await cancel(buyer,id);row=(await pool.query('SELECT * FROM goods WHERE id=$1',[g])).rows[0];assert.equal(row.status,'on-sale');assert.equal(row.stock,1);
 const second=(await checkout(buyer,{goodId:g,expectedPriceMinor:1000},randomUUID())).order.id;await listingStatus(seller,g,'off-shelf');await cancel(buyer,second);assert.equal((await pool.query('SELECT status FROM goods WHERE id=$1',[g])).rows[0].status,'off-shelf');
 await listingStatus(seller,g,'on-sale');const paidId=(await checkout(buyer,{goodId:g,expectedPriceMinor:1000},randomUUID())).order.id;await pay(buyer,paidId,{paymentChoice:'CONSUMPTION'});await adminUnshelf(g,{reason:'核查商品'},'test-admin');await dispute(buyer,paidId,{kind:'complaint',reason:'未交付'});await resolveDispute(paidId,'refund','批准退款','test-admin');await processDueOrders();
 row=(await pool.query('SELECT * FROM goods WHERE id=$1',[g])).rows[0];assert.equal(row.stock,1);assert.equal(row.off_shelf_reason,'admin-review');await assert.rejects(listingStatus(seller,g,'on-sale'),/管理员/);
});
test('账户交易和提现限制在服务端执行且不阻止取消退款',async()=>{
 const {adminRestriction}=await import('../../server/src/operations.js');const buyer=await person({consumption:5000}),seller=await person();await cashIncome(buyer,3000);const id=await reserve(buyer,seller);
 await adminRestriction(buyer.id,{scope:'trading',active:true,reason:'人工核查'},'test-admin');await assert.rejects(pay(buyer,id,{paymentChoice:'CONSUMPTION'}),/限制/);await cancel(buyer,id);
 await adminRestriction(buyer.id,{scope:'withdrawal',active:true,reason:'核对收款身份'},'test-admin');await assert.rejects(withdraw(buyer,{amountMinor:1000},randomUUID()),/限制/);
 await adminRestriction(buyer.id,{scope:'withdrawal',active:false,reason:'核对通过'},'test-admin');assert.equal((await withdraw(buyer,{amountMinor:1000},randomUUID())).ok,true);
});
test('真实聊天分页与幂等写入、已读仅确认实际展示范围',async()=>{
 const {createMessaging}=await import('../../server/src/messaging.js');const {idempotent,fail,requireId,requireProfile}=await import('../../server/src/security.js');const chat=createMessaging({pool,transaction,idempotent,fail,requireId,requireProfile});const a=await person(),b=await person();
 const key=randomUUID();const first=await chat.sendMessage(a,{userId:b.id,content:'第一条'},key);assert.equal((await chat.sendMessage(a,{userId:b.id,content:'第一条'},key)).id,first.id);
 await chat.sendMessage(a,{userId:b.id,content:'第二条'},randomUUID());await chat.readMessages(b,a.id,first.id);const list=await chat.conversations(b);assert.equal(list.unread,1);
 const messages=await chat.conversationMessages(b,a.id,new URLSearchParams({after:first.id}));assert.equal(messages.items.length,1);assert.equal(messages.items[0].content,'第二条');await assert.rejects(chat.sendMessage(a,{userId:b.id,content:'x'.repeat(501)},randomUUID()),/500/);
});
test('失败订单任务退避后不阻挡其他超时释放',async()=>{
 const buyer=await person({consumption:5000}),seller=await person();const broken=await reserve(buyer,seller),healthy=await reserve(buyer,seller);
 await pool.query("UPDATE orders SET payment_channel='UNCONFIGURED',payment_expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[broken]);await pool.query("UPDATE orders SET payment_expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[healthy]);
 const run=await processDueOrders();assert.ok(run.failed>=1);assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[healthy])).rows[0].status,'CANCELLED');assert.equal((await pool.query('SELECT attempts FROM order_job_failures WHERE order_id=$1',[broken])).rows[0].attempts,1);await processDueOrders();assert.equal((await pool.query('SELECT attempts FROM order_job_failures WHERE order_id=$1',[broken])).rows[0].attempts,1);
});

test('双方并发互购不同商品不因账户限制行锁和外键发生死锁',async()=>{
 const a=await person({consumption:5000}),b=await person({consumption:5000});const ga=await good(a,1000),gb=await good(b,1000);
 const [ra,rb]=await Promise.all([checkout(a,{goodId:gb,expectedPriceMinor:1000},randomUUID()),checkout(b,{goodId:ga,expectedPriceMinor:1000},randomUUID())]);assert.equal(ra.ok,true);assert.equal(rb.ok,true);await Promise.all([pay(a,ra.order.id,{paymentChoice:'CONSUMPTION'}),pay(b,rb.order.id,{paymentChoice:'CONSUMPTION'})]);
});


test('受限卖家不能接受新预订或支付，旧预订仍能取消',async()=>{
 const {adminRestriction}=await import('../../server/src/operations.js');const b=await person({consumption:5000}),s=await person();const id=await reserve(b,s);
 await adminRestriction(s.id,{scope:'trading',active:true,reason:'核查卖方'},'test');await assert.rejects(reserve(b,s),/限制/);await assert.rejects(pay(b,id,{paymentChoice:'CONSUMPTION'}),/限制/);await cancel(b,id);
});
test('提现结果未知与失败保留冻结；核实后退款或确认到账仅结算一次',async()=>{
 const u=await person();await cashIncome(u,10000);const first=await withdraw(u,{amountMinor:1000},randomUUID());const id=first.request.id;
 await processWithdrawal(id,'processing','审核通过','test');await processWithdrawal(id,'unknown','银行结果不明','test');await assert.rejects(processWithdrawal(id,'rejected','直接退回','test'),/状态/);
 assert.equal((await integrityReport()).internalOk,true);assert.equal((await pool.query('SELECT withdrawal_frozen FROM wallets WHERE user_id=$1',[u.id])).rows[0].withdrawal_frozen,'1000');
 await assert.rejects(processWithdrawal(id,'failed','确认失败','test'),/依据/);await processWithdrawal(id,'failed','确认失败','test','银行人工核查未到账');await processWithdrawal(id,'rejected','退回原积分','test','核查原转账未到账');assert.equal((await balance(u)).eligible,10000);
 const second=await withdraw(u,{amountMinor:1000},randomUUID());await processWithdrawal(second.request.id,'processing','审核通过','test');await saveControls({...defaults,withdrawals_open:false},'test');
 try{await processWithdrawal(second.request.id,'paid','TRANSFER-'+randomUUID(),'test');}finally{await saveControls(defaults,'test');}
 const row=(await pool.query('SELECT * FROM withdrawals WHERE id=$1',[second.request.id])).rows[0];await processWithdrawal(row.id,'paid','  '+row.note+'  ','test');await assert.rejects(processWithdrawal(row.id,'rejected','再次退款','test'),/状态/);assert.equal((await integrityReport()).internalOk,true);
});
test('真实数据库图片清理保护头像商品订单历史引用，超过24小时孤儿提交后清理且回滚不删文件',async()=>{
 const {createImageCleanup}=await import('../../server/src/imageCleanup.js');const u=await person(),buyer=await person({consumption:2000});const gid=await good(u);const order=await paid(buyer,u);await ship(u,order,{});const names=[];
 async function image(hours){const id=randomUUID(),name=id+'.jpg';await pool.query("INSERT INTO images(id,user_id,filename,bytes,created_at) VALUES($1,$2,$3,100,clock_timestamp()-$4*interval '1 hour')",[id,u.id,name,hours]);names.push({id,name});return names.at(-1);}
 const avatar=await image(26),listing=await image(26),snapshot=await image(26),legacy=await image(26),orphan=await image(26),young=await image(1);
 await pool.query('UPDATE users SET avatar=$2 WHERE id=$1',[u.id,'https://test/images/'+avatar.name]);await pool.query('UPDATE goods SET images=$2 WHERE id=$1',[gid,JSON.stringify(['https://test/images/'+listing.name])]);
 // Immutable history is populated on a fresh order, never changed.
 const historyId=randomUUID();await pool.query("INSERT INTO orders(id,good_id,buyer_id,seller_id,price,snapshot,status,category,policy,payment_expires_at) VALUES($1,$2,$3,$4,1000,$5,'PENDING_PAYMENT','其他','{}',clock_timestamp()+interval '15 minutes')",[historyId,gid,buyer.id,u.id,JSON.stringify({image:'https://test/images/'+snapshot.name})]);
 const legacyId=await reserve(buyer,u);await pool.query("INSERT INTO delivery_evidence(id,order_id,seller_id,game,game_server,recipient,description,images,evidence_hash) VALUES($1,$2,$3,'','','','历史记录',$4,'test')",[randomUUID(),legacyId,u.id,JSON.stringify(['https://test/images/'+legacy.name])]);
 // Scope only candidate selection to this test owner; previous runs retain unrelated fixtures.
 const fixturePool={query:(sql,args)=>sql.startsWith('SELECT id,user_id FROM images WHERE')?pool.query(sql.replace('WHERE created_at','WHERE user_id=$2 AND created_at'),[...args,u.id]):pool.query(sql,args)};
 const removed=[];const cleanup=createImageCleanup({pool:fixturePool,transaction,directory:'/isolated-images',unlink:async file=>removed.push(file)});const result=await cleanup.cleanupUnusedImages();assert.equal(result.stageFailed,0,JSON.stringify(result));assert.ok(removed.some(file=>file.endsWith(orphan.name)));assert.ok(!removed.some(file=>[avatar,listing,snapshot,legacy,young].some(item=>file.endsWith(item.name))));
 assert.equal((await pool.query('SELECT count(*) n FROM images WHERE id=ANY($1::uuid[])',[names.filter(n=>n!==orphan).map(n=>n.id)])).rows[0].n,'5');
 const rollback=await image(27);const crashed=createImageCleanup({pool,transaction:fn=>transaction(async db=>{await fn(db);throw new Error('forced rollback');}),unlink:async()=>{throw new Error('must not unlink');}});await crashed.enqueueUnusedImages();assert.equal((await pool.query('SELECT count(*) n FROM images WHERE id=$1',[rollback.id])).rows[0].n,'1');
});


test('phone authorization: server exchange, encryption, replay prevention, gating and audit',async()=>{
 const {bindPhone,revealPhone,requireVerifiedPhone}=await import('../../server/src/phone.js');
 const {listing}=await import('../../server/src/catalog.js');
 const buyer=await person(),seller=await person(),other=await person();
 const old={fetch:globalThis.fetch,appid:process.env.WECHAT_APP_ID,secret:process.env.WECHAT_APP_SECRET,key:process.env.PHONE_ENCRYPTION_KEY,required:process.env.PHONE_AUTH_REQUIRED};
 try{
  process.env.PHONE_AUTH_REQUIRED='true';process.env.WECHAT_APP_ID='isolated-phone-app';process.env.WECHAT_APP_SECRET=randomUUID();process.env.PHONE_ENCRYPTION_KEY='11'.repeat(32);
  await assert.rejects(()=>requireVerifiedPhone(buyer),/授权绑定手机号/);
  await assert.rejects(()=>checkout(buyer,{goodId:randomUUID(),expectedPriceMinor:1000},randomUUID()),/授权绑定手机号/);
  await assert.rejects(()=>listing(buyer,{},null,randomUUID()),/授权绑定手机号/);
  let exchanges=0;
  globalThis.fetch=async(url)=>{
   if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'isolated-token',expires_in:7200});
   exchanges++;return Response.json({phone_info:{purePhoneNumber:mockIdentity.localPhone,countryCode:mockIdentity.dialCode,watermark:{appid:'isolated-phone-app',timestamp:Math.floor(Date.now()/1000)}}});
  };
  const code=randomUUID(),bound=await bindPhone(buyer,{code,phoneConsent:true,privacyVersion:legalVersion});assert.equal(bound.phoneBound,true);assert.equal(bound.phoneMasked,mockIdentity.maskedPhone);
  const row=(await pool.query('SELECT * FROM users WHERE id=$1',[buyer.id])).rows[0];assert.ok(row.phone_verified_at);assert.ok(!row.phone_ciphertext.includes(mockIdentity.localPhone));
  await requireVerifiedPhone(buyer);
  await assert.rejects(()=>bindPhone(other,{code,phoneConsent:true,privacyVersion:legalVersion}),/授权已使用/);assert.equal(exchanges,1);
  await assert.rejects(()=>bindPhone(other,{code:randomUUID(),phoneNumber:mockIdentity.localPhone,phoneConsent:true,privacyVersion:legalVersion}),/重新获取/);
  const revealed=await revealPhone(buyer.id,'isolated-admin','处理订单售后联系客户');assert.equal(revealed.phone,mockIdentity.fullPhone);
  const audit=(await pool.query("SELECT details FROM platform_audit WHERE reference=$1 AND action='user-phone-revealed'",[buyer.id])).rows;assert.equal(audit.length,1);assert.ok(!JSON.stringify(audit).includes(mockIdentity.localPhone));
  const {adminUsers}=await import('../../server/src/operations.js');
  await assert.rejects(()=>adminUsers(new URLSearchParams({search:buyer.id})),{status:401});
  const listed=(await adminUsers(new URLSearchParams({search:buyer.id}),'isolated-list-admin')).items[0];
  assert.equal(listed.phoneNumber,mockIdentity.fullPhone);assert.equal(listed.phone_ciphertext,undefined);
  const access=(await pool.query("SELECT details FROM platform_audit WHERE actor='isolated-list-admin' AND action='user-phone-list-viewed' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(access.details.count,1);assert.deepEqual(access.details.userIds,[buyer.id]);assert.ok(!JSON.stringify(access).includes(mockIdentity.localPhone));
  const publicSnapshot=await (await import('../../server/src/snapshot.js')).snapshot(buyer);assert.ok(!JSON.stringify(publicSnapshot).includes(mockIdentity.localPhone));
  // A bound account can reserve normally; an unbound seller cannot relist.
  const id=await good(seller);assert.equal((await checkout(buyer,{goodId:id,expectedPriceMinor:1000},randomUUID())).ok,true);
 }finally{
  globalThis.fetch=old.fetch;
  for(const [key,value] of Object.entries({WECHAT_APP_ID:old.appid,WECHAT_APP_SECRET:old.secret,PHONE_ENCRYPTION_KEY:old.key,PHONE_AUTH_REQUIRED:old.required})){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 }
});

test('order inbox is owner scoped; explicit acknowledgments do not erase other accounts or newer notices',async()=>{
 const {inboxSummary,orderNotifications,readOrderNotifications}=await import('../../server/src/inbox.js');
 const buyer=await person({consumption:1000}),seller=await person(),stranger=await person();
 const id=await paid(buyer,seller),query=new URLSearchParams();
 let page=await orderNotifications(seller,query);assert.equal(page.items.length,1);assert.equal(page.items[0].role,'seller');assert.equal(page.items[0].orderId,id);assert.equal(page.items[0].read,false);
 assert.equal((await inboxSummary(seller)).awaitingDelivery,1);assert.equal((await inboxSummary(seller)).orderUnread,1);
 await readOrderNotifications(stranger,{ids:[page.items[0].id]});assert.equal((await inboxSummary(seller)).orderUnread,1);
 await pool.query("INSERT INTO notifications(user_id,order_id,kind,content) VALUES($1,$2,'test-new-notice','new event')",[seller.id,id]);
 await readOrderNotifications(seller,{ids:[page.items[0].id]});assert.equal((await inboxSummary(seller)).orderUnread,1);
 assert.equal((await orderNotifications(stranger,query)).items.length,0);
 await assert.rejects(()=>readOrderNotifications(seller,{ids:['9223372036854775808']}),/通知编号无效/);
});

test('retired consumption cannot fund new purchases; old money and payment records remain intact',async()=>{
 const buyer=await person({consumption:1000}),seller=await person(),id=await reserve(buyer,seller);
 const old=process.env.CONSUMPTION_POINTS_ENABLED;
 try{delete process.env.CONSUMPTION_POINTS_ENABLED;await assert.rejects(()=>pay(buyer,id,{paymentChoice:'CONSUMPTION'}),/消费积分已停用/);
  assert.equal((await pool.query('SELECT spendable FROM wallets WHERE user_id=$1',[buyer.id])).rows[0].spendable,'1000');
 }finally{process.env.CONSUMPTION_POINTS_ENABLED=old;}
});


test('grouped notifications keep one card per order and preserve unseen concurrent events',async()=>{
 const {notificationThreads,notificationHistory,readNotificationThread,inboxSummary}=await import('../../server/src/inbox.js');
 const buyer=await person({consumption:1000}),seller=await person(),other=await person();const id=await paid(buyer,seller);
 await pool.query("INSERT INTO notifications(user_id,order_id,kind,content) VALUES($1,$2,'thread-one','first'),($1,$2,'thread-two','second')",[seller.id,id]);
 let page=await notificationThreads(seller,new URLSearchParams());assert.equal(page.items.length,1);assert.match(page.items[0].orderCode,/^MM[0-9]+$/);
 const seen=page.items[0].id;
 await pool.query("INSERT INTO notifications(user_id,order_id,kind,content) VALUES($1,$2,'thread-concurrent','new unseen')",[seller.id,id]);
 await assert.rejects(()=>readNotificationThread(other,id,{seenId:seen}),/通知不存在/);
 await readNotificationThread(seller,id,{seenId:seen});assert.equal((await inboxSummary(seller)).orderUnread,1);
 assert.equal((await notificationHistory(seller,id,new URLSearchParams())).items.length,4);
 assert.equal((await notificationHistory(other,id,new URLSearchParams())).items.length,0);
 page=await notificationThreads(seller,new URLSearchParams());await readNotificationThread(seller,id,{seenId:page.items[0].id});assert.equal((await inboxSummary(seller)).orderUnread,0);
});
test('public codes immutable, user order accounting includes hidden histories, complaint queue is scoped',async()=>{
 const {adminOrders}=await import('../../server/src/admin.js');const {userOrderSummary}=await import('../../server/src/workspace.js');const {snapshot}=await import('../../server/src/snapshot.js');
 const buyer=await person({consumption:2000}),seller=await person();const first=await paid(buyer,seller),second=await reserve(buyer,seller);
 await dispute(buyer,first,{kind:'complaint',reason:'请求管理员核查订单'});
 const stats=await userOrderSummary(buyer.id);assert.equal(stats.total,'2');assert.equal(stats.active,'2');assert.equal(stats.complaints,'1');
 const complaints=await adminOrders(new URLSearchParams({scope:'complaints',userId:buyer.id}));assert.equal(complaints.items.length,1);assert.equal(complaints.items[0].id,first);
 const all=await adminOrders(new URLSearchParams({scope:'all',userId:buyer.id}));assert.equal(all.items.length,2);
 assert.match(all.items[0].orderCode,/^MM[0-9]+$/);assert.match(all.items[0].buyerCode,/^U[0-9]+$/);
 const byCode=await adminOrders(new URLSearchParams({search:all.items[0].orderCode}));assert.equal(byCode.items.length,1);
 await assert.rejects(()=>pool.query('UPDATE orders SET public_no=public_no+1000000 WHERE id=$1',[second]),/immutable/);
 await assert.rejects(()=>pool.query('UPDATE users SET public_no=public_no+1000000 WHERE id=$1',[buyer.id]),/immutable/);
 const light=await snapshot(buyer,{light:true});assert.equal(light.light,true);assert.equal(light.orders.length,0);assert.equal(light.listings.length,0);assert.equal(light.counts.orders,2);
});


test('goods, seller, withdrawals and ledger consistently expose searchable short codes',async()=>{
 const {adminGoods,adminLedger,adminUsers}=await import('../../server/src/operations.js');const {withdrawalHistory}=await import('../../server/src/admin.js');
 const seller=await person();await cashIncome(seller,2000);const gid=await good(seller),query=new URLSearchParams({search:gid});
 const goods=await adminGoods(query),item=goods.items[0];assert.match(item.goodCode,/^G[0-9]+$/);assert.match(item.sellerCode,/^U[0-9]+$/);
 assert.equal((await adminGoods(new URLSearchParams({search:item.goodCode}))).items[0].id,gid);
 assert.ok((await adminGoods(new URLSearchParams({search:item.sellerCode}))).items.some(g=>g.id===gid));
 assert.equal((await adminUsers(new URLSearchParams({search:item.sellerCode}),'isolated-admin')).items[0].userId,seller.id);
 await assert.rejects(()=>pool.query('UPDATE goods SET public_no=public_no+1000000 WHERE id=$1',[gid]),/immutable/);
 const request=await withdraw(seller,{amountMinor:1000},randomUUID());const rows=await withdrawalHistory(new URLSearchParams({status:'all'})),w=rows.items.find(w=>w.id===request.request.id);assert.match(w.withdrawalCode,/^W[0-9]+$/);assert.equal(w.userCode,item.sellerCode);
 await assert.rejects(()=>pool.query('UPDATE withdrawals SET public_no=public_no+1000000 WHERE id=$1',[w.id]),/immutable/);
 const ledger=await adminLedger(new URLSearchParams({userId:item.sellerCode,reference:w.withdrawalCode}));assert.equal(ledger.items.length,1);assert.equal(ledger.items[0].referenceCode,w.withdrawalCode);assert.equal(ledger.items[0].userCode,item.sellerCode);assert.match(ledger.items[0].ledgerCode,/^L[0-9]+$/);
});


test('closure review is read-only, finds active orders and distinguishes available from frozen money',async()=>{
 const {closureReview}=await import('../../server/src/closureReview.js'),{orderAudit}=await import('../../server/src/admin.js');
 const buyer=await person({consumption:1000,income:2000,mature:true}),seller=await person();const id=await paid(buyer,seller);
 const before=(await pool.query('SELECT * FROM wallets WHERE user_id=$1',[buyer.id])).rows[0];
 const report=await closureReview(buyer.id);assert.equal(report.activeOrders,'1');assert.equal(report.assessmentOnly,true);assert.equal(report.closureImplemented,true);assert.ok(report.blockers.some(b=>b.includes('进行中订单')));assert.equal(report.balancesMinor.eligible,'2000');assert.ok(report.orders[0].orderCode.startsWith('MM'));
 assert.deepEqual((await pool.query('SELECT * FROM wallets WHERE user_id=$1',[buyer.id])).rows[0],before);
 assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'WAITING_DELIVERY');
 const audit=await orderAudit(id);assert.ok(audit.some(e=>e.actorLabel.includes('U')));assert.ok(!audit[0].actorLabel.includes(buyer.id));
});


test('account closure retains records, blocks login and new trading, and hides public identity',async()=>{
 const {closeAccount,closureReview}=await import('../../server/src/closureReview.js');const {catalog,saveProfile}=await import('../../server/src/catalog.js');const {myOrders}=await import('../../server/src/history.js');const {adminUsers}=await import('../../server/src/operations.js');const security=await import('../../server/src/security.js');
 const buyer=await person({consumption:1000}),seller=await person();const id=await paid(buyer,seller);await dispute(buyer,id,{kind:'complaint',reason:'退款后关闭账号核查'});await resolveDispute(id,'refund','核查后退回原支付来源','isolated-admin');assert.equal((await closureReview(seller.id)).canClose,false);await processDueOrders();
 const review=await closureReview(seller.id);assert.equal(review.canClose,true);
 const token='ab'.repeat(32);await pool.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[security.hash(token),seller.id]);
 const body={identityVerified:true,reason:'已核实本人申请并核清账户',expectedUserCode:review.userCode,expectedAccountVersion:review.accountVersion};await closeAccount(seller.id,body,'isolated-admin');
 assert.equal((await pool.query('SELECT count(*) n FROM users WHERE id=$1 AND closed_at IS NOT NULL',[seller.id])).rows[0].n,'1');assert.equal((await pool.query('SELECT count(*) n FROM orders WHERE id=$1',[id])).rows[0].n,'1');
 await assert.rejects(()=>security.authenticate({headers:{authorization:'Bearer '+token}}),/登录已过期/);
 await assert.rejects(()=>saveProfile(seller,{nickname:'重新设置'}),/已注销/);
 const goods=await catalog(buyer,new URLSearchParams({q:'土拨鼠'}));assert.ok(!goods.some(g=>g.sellerId===seller.id));
 const orders=await myOrders(buyer,new URLSearchParams());assert.equal(orders.items.find(o=>o.id===id).seller,'已注销用户');assert.equal(orders.items.find(o=>o.id===id).image,'');
 assert.equal((await adminUsers(new URLSearchParams({search:review.userCode}),'isolated-admin')).items[0].nickname,seller.nickname);
 await assert.rejects(()=>pool.query('UPDATE users SET closed_at=NULL WHERE id=$1',[seller.id]),/cannot be reopened/);
 assert.equal((await closeAccount(seller.id,body,'isolated-admin')).alreadyClosed,true);
 const oldFetch=globalThis.fetch,oldApp=process.env.WECHAT_APP_ID,oldSecret=process.env.WECHAT_APP_SECRET;
 try{process.env.WECHAT_APP_ID='isolated-closed';process.env.WECHAT_APP_SECRET='isolated';globalThis.fetch=async()=>Response.json({openid:seller.id});await assert.rejects(()=>security.login('test-code','',{serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:legalVersion,privacyVersion:legalVersion}),e=>e.publicCode==='ACCOUNT_CLOSED');}finally{globalThis.fetch=oldFetch;if(oldApp===undefined)delete process.env.WECHAT_APP_ID;else process.env.WECHAT_APP_ID=oldApp;if(oldSecret===undefined)delete process.env.WECHAT_APP_SECRET;else process.env.WECHAT_APP_SECRET=oldSecret;}
});
test('closure execution reviews again and cannot race a new order or bypass nonzero balances',async()=>{
 const {closeAccount,closureReview}=await import('../../server/src/closureReview.js');const rich=await person({income:1000,mature:true});let v=await closureReview(rich.id);assert.equal(v.canClose,false);await assert.rejects(()=>closeAccount(rich.id,{identityVerified:true,reason:'已核验本人申请关闭账户',expectedUserCode:v.userCode,expectedAccountVersion:v.accountVersion},'admin'),/未结订单、余额/);
 const seller=await person(),buyer=await person(),gid=await good(seller);v=await closureReview(seller.id);assert.equal(v.canClose,true);await checkout(buyer,{goodId:gid,expectedPriceMinor:1000},randomUUID());await assert.rejects(()=>closeAccount(seller.id,{identityVerified:true,reason:'已核验本人申请关闭账户',expectedUserCode:v.userCode,expectedAccountVersion:v.accountVersion},'admin'),/未结订单、余额/);
 const closingBuyer=await person(),anotherSeller=await person(),anotherGood=await good(anotherSeller);const review=await closureReview(closingBuyer.id);
 const result=await Promise.allSettled([closeAccount(closingBuyer.id,{identityVerified:true,reason:'已核验本人申请关闭账户',expectedUserCode:review.userCode,expectedAccountVersion:review.accountVersion},'admin'),checkout(closingBuyer,{goodId:anotherGood,expectedPriceMinor:1000},randomUUID())]);assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
});
test('unshipped refund request is blocked before its deadline and becomes a frozen dispute afterwards',async()=>{
 const buyer=await person({consumption:1000}),seller=await person(),id=await paid(buyer,seller);await assert.rejects(()=>dispute(buyer,id,{kind:'refund',reason:'卖家尚未发货'}),/尚未达到/);
 await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE orders SET refund_eligible_at=now()-interval '1 hour' WHERE id=$1",[id]);});
 await dispute(buyer,id,{kind:'refund',reason:'未发货申请退款'});assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'DISPUTED');
});


test('未发货退款协商：冻结、卖家决策、超时、平台核实交付和原来源幂等退款',async t=>{
 const {respondRefund}=await import('../../server/src/refundNegotiation.js');
 const get=async id=>(await pool.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
 async function fixture(){const b=await person({income:2000,mature:true}),s=await person();const id=await paid(b,s,'WITHDRAWABLE');return {b,s,id};}
 async function eligible(id){await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE orders SET refund_eligible_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[id]);});}
 await t.test('提前申请被拒，申请后不可发货和收货，不能跳过卖家直接后台退款',async()=>{
  const x=await fixture();await assert.rejects(dispute(x.b,x.id,{kind:'refund',reason:'不再需要'}),/尚未/);await eligible(x.id);await dispute(x.b,x.id,{kind:'refund',reason:'尚未发货'});
  assert.equal((await get(x.id)).refund_stage,'pending_seller');await assert.rejects(ship(x.s,x.id,proof));await assert.rejects(receipt(x.b,x.id));await assert.rejects(resolveDispute(x.id,'refund','不能跳过协商','test'),/先选择平台介入/);
  await assert.rejects(respondRefund(x.b,x.id,{action:'agree'}),/只有/);await assert.rejects(respondRefund(x.s,x.id,{action:'agree',amount:999}),/参数/);
  const replies=await Promise.all(Array.from({length:4},()=>respondRefund(x.s,x.id,{action:'agree'})));assert.ok(replies.every(r=>r.ok));assert.equal((await get(x.id)).status,'REFUNDING');await processDueOrders();await processDueOrders();
  assert.equal((await get(x.id)).status,'REFUNDED');assert.equal((await balance(x.b)).trading,2000);assert.equal((await balance(x.b)).eligible,2000);
  assert.equal((await pool.query("SELECT count(*) n FROM ledger WHERE reference=$1 AND kind='purchase-refunded'",[x.id])).rows[0].n,'1');assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[(await get(x.id)).good_id])).rows[0].stock,1);
 });
 await t.test('卖家拒绝须理由，转平台不退款；未发货不能结算，核实交付后给予完整收货期限',async()=>{
  const x=await fixture();await eligible(x.id);await dispute(x.b,x.id,{kind:'refund',reason:'尚未发货'});await assert.rejects(respondRefund(x.s,x.id,{action:'reject'}),/理由/);
  await respondRefund(x.s,x.id,{action:'reject',reason:'双方对交付存在分歧'});await respondRefund(x.s,x.id,{action:'reject',reason:'重复提交'});
  assert.equal((await get(x.id)).refund_stage,'platform_review');await assert.rejects(respondRefund(x.s,x.id,{action:'agree'}));await assert.rejects(resolveDispute(x.id,'settle','直接结算被禁止','test'));
  await resolveDispute(x.id,'resume-delivery','核对游戏记录和双方截图确认已交付','test');let o=await get(x.id);assert.equal(o.status,'DELIVERED');assert.ok(+o.receipt_due_at-Date.now()>6*86400000);
  await assert.rejects(dispute(x.b,x.id,{kind:'refund',reason:'旧页面重试'}),/旧的未发货退款/);
  const revision=o.dispute_revision;await assert.rejects(dispute(x.b,x.id,{kind:'complaint',reason:'旧投诉请求',disputeRevision:revision-1}),/申请已更新/);await dispute(x.b,x.id,{kind:'complaint',reason:'恢复后买家仍有异议'});
  await assert.rejects(resolveDispute(x.id,'refund','旧页面不应批准新申请','test',revision),/申请已更新/);
  assert.equal((await pool.query("SELECT count(*) n FROM notifications WHERE order_id=$1 AND kind LIKE 'dispute-open:%'",[x.id])).rows[0].n,'2');
  await resolveDispute(x.id,'resume-delivery','再次核对完整交付记录和双方截图','test',(await get(x.id)).dispute_revision);
  await receipt(x.b,x.id);assert.equal((await get(x.id)).status,'COMPLETED');
 });
 await t.test('卖家处理过期仅转平台且冻结，不会自动退款或增加库存',async()=>{
  const x=await fixture();await eligible(x.id);await dispute(x.b,x.id,{kind:'refund',reason:'尚未发货'});
  await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE orders SET refund_response_due_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[x.id]);await db.query("UPDATE order_worker_schedule SET next_check_at=(SELECT refund_response_due_at FROM orders WHERE id=$1) WHERE order_id=$1",[x.id]);});
  const r=await respondRefund(x.s,x.id,{action:'agree'});assert.equal(r.ok,false);let o=await get(x.id);assert.equal(o.status,'DISPUTED');assert.equal(o.refund_seller_decision,'timeout');await processDueOrders();assert.equal((await get(x.id)).status,'DISPUTED');
  assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[o.good_id])).rows[0].stock,0);await resolveDispute(x.id,'refund','核查确认尚未发货退款','test');await processDueOrders();assert.equal((await get(x.id)).status,'REFUNDED');
 });
 await t.test('发货与退款并发只允许一种状态获胜；定时任务将超时申请转平台',async()=>{
  const x=await fixture();await eligible(x.id);const r=await Promise.allSettled([dispute(x.b,x.id,{kind:'refund',reason:'并发退款申请'}),ship(x.s,x.id,proof)]);assert.equal(r.filter(v=>v.status==='fulfilled').length,1);
  const o=await get(x.id);if(o.status==='DELIVERED')await receipt(x.b,x.id);else {await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE orders SET refund_response_due_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[x.id]);await db.query("UPDATE order_worker_schedule SET next_check_at=(SELECT refund_response_due_at FROM orders WHERE id=$1) WHERE order_id=$1",[x.id]);});await processDueOrders();assert.equal((await get(x.id)).refund_seller_decision,'timeout');await resolveDispute(x.id,'refund','定时转平台后核查退款','test');await processDueOrders();}
 });
 await t.test('退款门槛与卖家发货期限解耦，卖家处理期限写入新订单快照',async()=>{
  const {saveRules,rules}=await import('../../server/src/rules.js');const original=await rules(pool);
  try{await saveRules({...original,refund_hours:1,refund_response_hours:5},'test');const b=await person(),s=await person(),id=await reserve(b,s);assert.equal((await get(id)).policy.refund_response_hours,5);await cancel(b,id);}finally{await saveRules(original,'test');}
 });
 await t.test('数据库拒绝绕过协商状态修改和卖家身份伪造',async()=>{
  const x=await fixture();await eligible(x.id);await dispute(x.b,x.id,{kind:'refund',reason:'尚未发货'});
  await assert.rejects(pool.query("UPDATE orders SET refund_stage='approved',status='REFUNDING' WHERE id=$1",[x.id]));
  await assert.rejects(transaction(async db=>{await db.query("SELECT set_config('market.order_actor',$1,true),set_config('market.order_role','seller',true)",[x.b.id]);await db.query("UPDATE orders SET refund_stage='approved',refund_seller_decision='agree',status='REFUNDING' WHERE id=$1",[x.id]);}));
  await resolveDispute(x.id,'intervene','提前介入核对双方证据','test');assert.equal((await get(x.id)).refund_stage,'platform_review');await resolveDispute(x.id,'refund','核查尚未发货后退款','test');await processDueOrders();
 });
 assert.equal((await integrityReport()).internalOk,true);
});

test('目录可选20条游标不漏同毫秒商品；旧请求仍返回50条完整数据',async()=>{
 const {catalog}=await import('../../server/src/catalog.js');const seller=await person(),buyer=await person();const term='catalog'+randomUUID().replaceAll('-','');
 for(let i=0;i<55;i++)await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images,description,created_at) VALUES($1,$2,$3,'其他',100,1,'[]','full description','2026-01-01 00:00:00+00'::timestamptz+$4*interval '1 microsecond')",[randomUUID(),seller.id,term,i]);
 const legacy=await catalog(buyer,new URLSearchParams({q:term}));assert.equal(legacy.length,50);assert.equal(legacy[0].desc,'full description');
 const all=[];let cursor;do{const q=new URLSearchParams({q:term,limit:'20',compact:'1'});if(cursor)q.set('cursor',cursor);const rows=await catalog(buyer,q);all.push(...rows);cursor=rows.length===20?rows.at(-1).catalogCursor:null;assert.ok(rows.every(g=>g.desc===undefined));}while(cursor);
 assert.equal(all.length,55);assert.equal(new Set(all.map(g=>g.id)).size,55);assert.deepEqual(all.slice(0,50).map(g=>g.id),legacy.map(g=>g.id));
});

