import {requireCurrentLegal,requireTradingConsents} from './legal.js';
import { requireVerifiedPhone } from './phone.js';
import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {fail,requireProfile,hash} from './security.js';
import {lockOrder,notifyOrder} from './orderAccess.js';
import {participant,transition} from './orderStateMachine.js';
import {lockWallets,entry,paymentHolds} from './money.js';
import {balances,reserveWechatIncome,consumeWechatIncome,restore} from './settlements.js';
import {assertWalletIntegrity} from './integrity.js';
import {controls} from './controls.js';
import {checkTrade,markRisk} from './risk.js';
import {resetBuyerCancellations} from './cancelGuard.js';
import {assertAccountAllowed} from './operations.js';
import {configuredWechatClient,wechatCollectionEnabled} from './wechatPay.js';
import {assertPaymentClient,reconcilePaymentClosure} from './paymentRecovery.js';

let provider=()=>configuredWechatClient();
// Tests replace the transport, never verification/accounting rules or production environment.
export function setWechatProviderForTests(value){if(new URL(process.env.DATABASE_URL || 'postgres:///invalid').pathname!=='/mini_market_integration_test')throw new Error('Test database required');provider=value;}
const later=(now,amount,unit)=>new Date(new Date(now).getTime()+amount*unit);
const due=(date,now)=>date!=null && new Date(date)<=new Date(now);
export function usableWechatPrepay(payment,now){
 const created=payment.prepay_created_at ?? payment.created_at;
 const age=+new Date(now)-+new Date(created);
 return Boolean(payment.prepay_id && created && Number.isFinite(age) && age>=0 && age<2*3600000);
}
function validatePayment(data,p,order){
 if(!data || data.trade_state!=='SUCCESS' || data.trade_type!=='JSAPI' || data.appid!==p.appid || data.mchid!==p.mchid || data.out_trade_no!==p.out_trade_no || data.payer?.openid!==p.payer_openid || data.amount?.total!==Number(p.amount) || data.amount?.currency!=='CNY' || Number(order.price)!==Number(p.amount)+Number(p.consumption_offset)+Number(p.income_offset) || typeof data.transaction_id!=='string' || !/^\d{20,64}$/.test(data.transaction_id) || !Number.isFinite(Date.parse(data.success_time)))fail('微信付款信息与原订单不一致，暂不入账，请联系管理员',503);
}
async function attempt(db,id){const p=(await db.query('SELECT * FROM wechat_payments WHERE order_id=$1',[id])).rows[0];if(!p)fail('微信支付记录不存在',409);return p;}
export async function confirmWechatPayment(db,order,data){
 const p=await attempt(db,order.id);validatePayment(data,p,order);
 const existing=(await db.query('SELECT * FROM wechat_payment_receipts WHERE order_id=$1',[order.id])).rows[0];
 if(existing){if(existing.transaction_id!==data.transaction_id)fail('同一订单出现不同微信交易号，需人工核查',503);return true;}
 if(order.status!=='PENDING_PAYMENT' || order.paid_at)fail('微信已付款但订单状态异常，保留渠道记录并联系管理员核对',503);
 let quotaReview=false;
 try{await checkTrade(db,{id:order.buyer_id},Number(order.price),'cash-confirm',order.id);}catch(error){if(![409,429,503].includes(error.status))throw error;quotaReview=true;}
 await resetBuyerCancellations(db,order.buyer_id);
 await lockWallets(db,[order.buyer_id,order.seller_id]);await assertWalletIntegrity(db,[order.buyer_id,order.seller_id]);
 await db.query('INSERT INTO wechat_payment_receipts(order_id,transaction_id,amount,success_at,proof_hash) VALUES($1,$2,$3,$4,$5)',[order.id,data.transaction_id,p.amount,data.success_time,hash(JSON.stringify(data))]);
 const amount=Number(p.amount);
 if(Number(p.income_offset) && await consumeWechatIncome(db,order.buyer_id,order.id,Number(p.income_offset)))quotaReview=true;
 await entry(db,order.buyer_id,'wechat-order-funded',order.id,[amount,0,0,0]);
 await entry(db,order.buyer_id,'purchase',order.id,[-amount-Number(p.consumption_offset),0,0,-Number(p.income_offset)]);
 await entry(db,order.seller_id,'sale-reserved',order.id,[0,Number(order.price),0,0]);
 const now=order.server_now;
 await transition(db,order,'WAITING_DELIVERY',{id:order.buyer_id,role:'buyer'},'wechat-paid','微信付款已确认，计入本订单；如有余额抵扣，按下单时锁定的来源扣除',{payment_spendable:amount+Number(p.consumption_offset),payment_withdrawable:Number(p.income_offset),payment_choice:'WECHAT',paid_at:new Date(data.success_time),ship_due_at:later(now,order.policy.shipping_hours,3600000),refund_eligible_at:later(new Date(data.success_time),order.policy.refund_hours,3600000)});
 await markRisk(db,order);
 const state=await controls(db);const restricted=await db.query("SELECT 1 WHERE EXISTS(SELECT 1 FROM account_restrictions WHERE user_id=ANY($1::uuid[]) AND scope='trading' AND active) OR EXISTS(SELECT 1 FROM orders WHERE risk_hold AND (buyer_id=ANY($1::uuid[]) OR seller_id=ANY($1::uuid[]))) OR EXISTS(SELECT 1 FROM users WHERE id=ANY($1::uuid[]) AND closed_at IS NOT NULL)",[[order.buyer_id,order.seller_id]]);
 if(!state.orders_open || restricted.rows.length || quotaReview){await db.query('UPDATE orders SET risk_hold=true WHERE id=$1',[order.id]);await db.query("INSERT INTO risk_events(order_id,user_id,code,hold,note) VALUES($1,$2,'CASH_PAID_REVIEW',true,'已付款时平台、额度或账户状态需要复核，真实资金记账后暂停结算') ON CONFLICT DO NOTHING",[order.id,order.seller_id]);}
 await notifyOrder(db,order,'paid','微信支付已确认，请卖家尽快发货；资金暂不可提现');return true;
}
const prepayRequests=new Map();
export async function prepayWechat(user,id,body={}){
 const key=user.id+':'+id,fingerprint=JSON.stringify([body.deduction||null,body.expectedOffsetMinor??null]);
 const pending=prepayRequests.get(key);if(pending){if(pending.fingerprint!==fingerprint)fail('此订单正在确认另一组付款金额，请稍后刷新',409);return pending.promise;}
 if(prepayRequests.size>=4)fail('微信付款准备繁忙，请稍后重试',503);
 const entry={fingerprint,promise:null};entry.promise=prepareWechatPrepay(user,id,body).finally(()=>prepayRequests.delete(key));prepayRequests.set(key,entry);return entry.promise;
}
async function prepareWechatPrepay(user,id,body={}){
 requireCurrentLegal(user);
 await requireVerifiedPhone(user);
 requireProfile(user);if(!wechatCollectionEnabled(process.env,user.id))fail('当前账号尚未开放微信付款，请等待平台完成真机验收',503);
 const client=await provider();
 return transaction(async db=>{
  const order=await lockOrder(db,id),actor=participant(order,user.id);if(actor.role!=='buyer')fail('只有订单买家可以发起付款',403);
  if(order.status!=='PENDING_PAYMENT' || order.paid_at)fail('订单当前不能发起微信付款',409);
  if(due(order.payment_expires_at,order.server_now))fail('订单支付期限已到，请刷新订单',409);
  await requireTradingConsents(db,order.buyer_id,order.seller_id);
  for(const accountId of [order.buyer_id,order.seller_id].sort())await assertAccountAllowed(db,accountId,'trading');
  await checkTrade(db,user,Number(order.price),'wechat-prepay',order.id);
  await markRisk(db,order);if(order.risk_hold)return {riskBlocked:true};
  let p=(await db.query('SELECT * FROM wechat_payments WHERE order_id=$1',[id])).rows[0];
  if(!p){
   const deduction=body.deduction || 'NONE';if(deduction==='CONSUMPTION' && process.env.CONSUMPTION_POINTS_ENABLED!=='true')fail('消费积分已停用，请使用微信付款或交易收益抵扣');if(!['NONE','CONSUMPTION','WITHDRAWABLE'].includes(deduction))fail('抵扣方式无效');
   await lockWallets(db,[user.id]);await assertWalletIntegrity(db,[user.id]);
   const wallet=(await db.query('SELECT spendable FROM wallets WHERE user_id=$1',[user.id])).rows[0],holds=await paymentHolds(db,user.id),income=await balances(db,user.id);
   const offset=deduction==='NONE'?0:Math.min(Number(order.price),deduction==='CONSUMPTION'?Number(wallet.spendable)-holds.consumption:income.trading);
   const expected=body.expectedOffsetMinor ?? 0;
   if(!Number.isSafeInteger(expected) || expected!==offset || deduction!=='NONE' && offset<=0)fail('抵扣余额已变化，请重新确认付款金额',409);
   if(offset>=Number(order.price))fail('余额已足够全额支付，请重新选择积分付款',409);
   const consumption=deduction==='CONSUMPTION'?offset:0,available=deduction==='WITHDRAWABLE'?offset:0;
   const buyer=(await db.query('SELECT openid FROM users WHERE id=$1',[user.id])).rows[0];
   p=(await db.query('INSERT INTO wechat_payments(order_id,out_trade_no,appid,mchid,payer_openid,amount,consumption_offset,income_offset,dispatch_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8,0) RETURNING *',[id,randomUUID().replaceAll('-',''),process.env.WECHAT_APP_ID,process.env.WECHAT_PAY_MCH_ID,buyer.openid,Number(order.price)-offset,consumption,available])).rows[0];
   if(available)await reserveWechatIncome(db,user.id,id,available);
   await db.query("UPDATE orders SET payment_channel='WECHAT',payment_wechat=$2,payment_offset_choice=$3 WHERE id=$1",[id,p.amount,offset?deduction:null]);
  }else if(body.deduction && (body.deduction!==(Number(p.consumption_offset)?'CONSUMPTION':Number(p.income_offset)?'WITHDRAWABLE':'NONE') || body.expectedOffsetMinor!==Number(p.consumption_offset)+Number(p.income_offset))){
   fail('此订单已锁定付款金额及抵扣来源；如需更改请先取消订单',409);
  }
  assertPaymentClient(p,client);
  if(Number(p.income_offset)>0 && (await db.query('SELECT 1 FROM wechat_income_holds h JOIN income_lots l ON l.id=h.lot_id WHERE h.order_id=$1 AND (l.held OR l.unlock_at IS NULL OR l.unlock_at>clock_timestamp()) LIMIT 1',[id])).rowCount)fail('此订单抵扣收益尚未解锁或已冻结，请先取消订单，再选择微信全额付款',409);
  if(p.prepay_rejected)fail('此订单预支付已被渠道拒绝，请先取消订单，核查支付配置后重新下单',409);
  if(usableWechatPrepay(p,order.server_now))return {ok:true,payment:client.paymentParameters(p.prepay_id)};
  // Persist the attempt before network I/O. A timeout cannot erase its fixed merchant order number.
  return {attempt:p,expiresAt:order.payment_expires_at};
 }).then(async result=>{
  if(result.riskBlocked)fail('交易触发风险审核，不能发起微信付款，请联系管理员',409);
  if(result.payment)return result;
  // Commit dispatch intent before network I/O: a crash cannot roll a sent request back to "never sent".
  const dispatch=await transaction(async db=>{
   const order=await lockOrder(db,id),p=await attempt(db,id);if(order.status!=='PENDING_PAYMENT')return {ok:false,reason:'changed'};
   assertPaymentClient(p,client);await requireTradingConsents(db,order.buyer_id,order.seller_id);
   for(const accountId of [order.buyer_id,order.seller_id].sort())await assertAccountAllowed(db,accountId,'trading');
   await checkTrade(db,user,Number(order.price),'wechat-prepay',order.id);await markRisk(db,order);if(order.risk_hold)return {riskBlocked:true};
   if(p.prepay_rejected)fail('预支付已被拒绝，请先取消后重新下单',409);
   if(usableWechatPrepay(p,order.server_now))return {ok:true,payment:client.paymentParameters(p.prepay_id)};
   if(due(order.payment_expires_at,order.server_now))fail('订单支付期限已到，请取消或刷新订单',409);
   return {dispatchCount:(await db.query('UPDATE wechat_payments SET dispatch_count=CASE WHEN dispatch_count>=0 THEN dispatch_count+1 ELSE dispatch_count-1 END WHERE order_id=$1 RETURNING dispatch_count',[id])).rows[0].dispatch_count};
  });
  if(dispatch.riskBlocked)fail('交易触发风险审核，不能发起微信付款，请联系管理员',409);
  if(dispatch.payment||!dispatch.dispatchCount)return dispatch;
  // Reacquire the same order lock. Cancellation can safely win between preparation and sending.
  const response=await transaction(async db=>{
   const order=await lockOrder(db,id),p=await attempt(db,id);if(order.status!=='PENDING_PAYMENT')return {ok:false,reason:'changed'};
   assertPaymentClient(p,client);if(p.dispatch_count!==dispatch.dispatchCount)return {ok:false,reason:'changed'};
   await requireTradingConsents(db,order.buyer_id,order.seller_id);
   for(const accountId of [order.buyer_id,order.seller_id].sort())await assertAccountAllowed(db,accountId,'trading');
   await checkTrade(db,user,Number(order.price),'wechat-prepay',order.id);
   await markRisk(db,order);if(order.risk_hold)return {riskBlocked:true};
   if(p.prepay_rejected)fail('预支付已被拒绝，请先取消后重新下单',409);
   if(usableWechatPrepay(p,order.server_now))return {ok:true,payment:client.paymentParameters(p.prepay_id)};
   if(due(order.payment_expires_at,order.server_now))fail('订单支付期限已到，请取消或刷新订单',409);
   let value;try{value=await client.prepay({outTradeNo:p.out_trade_no,openid:p.payer_openid,amount:Number(p.amount),expiresAt:order.payment_expires_at});}
   catch(error){if(['NO_AUTH','APPID_MCHID_NOT_MATCH','PARAM_ERROR'].includes(error.channelCode))await db.query('UPDATE wechat_payments SET prepay_rejected=true WHERE order_id=$1',[id]);return {error};}
   if(typeof value.prepay_id!=='string')fail('微信预支付结果无效，请查单后重试',503);
   await db.query('UPDATE wechat_payments SET prepay_id=$2,prepay_created_at=$3 WHERE order_id=$1',[id,value.prepay_id,order.server_now]);return {ok:true,payment:client.paymentParameters(value.prepay_id)};
  });
  if(response.riskBlocked)fail('交易触发风险审核，未发起新的微信付款，请联系管理员',409);
  if(response.error)throw response.error;return response;
 });
}
export async function queryWechatOrder(db,order){
 const p=await attempt(db,order.id),client=await provider();let data;
 assertPaymentClient(p,client);
 try{data=await client.queryOrder(p.out_trade_no);}catch(error){if(error.channelCode==='ORDER_NOT_EXIST')data={trade_state:'NOT_CREATED',out_trade_no:p.out_trade_no,appid:p.appid,mchid:p.mchid};else throw error;}
 if(!data||data.out_trade_no!==p.out_trade_no || data.appid!==p.appid || data.mchid!==p.mchid)fail('微信查单身份不匹配',503);
 if(data.trade_state==='SUCCESS')await confirmWechatPayment(db,order,data);
 await db.query("UPDATE wechat_payments SET next_check_at=clock_timestamp()+interval '1 minute' WHERE order_id=$1",[order.id]);
 return data;
}
const paymentSyncs=new Map();
export async function syncWechat(user,id){
 const key=user.id+':'+id;if(paymentSyncs.has(key))return paymentSyncs.get(key);
 // Coalesce repeated taps before borrowing a connection; leave pool capacity for other APIs.
 if(paymentSyncs.size>=4)fail('支付核对繁忙，请稍后刷新；订单会继续自动核对',503);
 const work=transaction(async db=>{const order=await lockOrder(db,id);if(participant(order,user.id).role!=='buyer')fail('只有订单买家可以核对付款',403);if(['REFUNDING','REFUNDED','CANCELLED'].includes(order.status))return {ok:false,reason:'closed'};if(order.paid_at)return {ok:true};if(order.status!=='PENDING_PAYMENT')return {ok:false,reason:'closed'};await queryWechatOrder(db,order);return {ok:Boolean(order.paid_at),reason:order.paid_at?'paid':'pending'};}).finally(()=>paymentSyncs.delete(key));
 paymentSyncs.set(key,work);return work;
}
export async function closeWechatOrder(db,order,reason){
 const p=await attempt(db,order.id);
 const proof=await reconcilePaymentClosure({payment:p,order,getClient:()=>provider(),query:()=>queryWechatOrder(db,order)});if(!proof)return false;
 await db.query("INSERT INTO payment_checks(order_id,channel,result,note) VALUES($1,'WECHAT','CLOSED',$2)",[order.id,proof+'；'+reason]);return true;
}
function validateRefund(data,p,r,receipt){
 const state=data.status || data.refund_status;
 if(state!=='SUCCESS' || data.out_trade_no!==p.out_trade_no || data.out_refund_no!==r.out_refund_no || data.transaction_id!==receipt.transaction_id || data.amount?.total!==Number(p.amount) || data.amount?.refund!==Number(r.amount) || (data.amount.currency && data.amount.currency!=='CNY') || typeof data.refund_id!=='string' || !/^\d{20,64}$/.test(data.refund_id) || !Number.isFinite(Date.parse(data.success_time)))fail('微信退款结果与原支付不一致，暂不结束退款',503);
}
export async function finishWechatRefund(db,order,data){
 const p=await attempt(db,order.id),r=(await db.query('SELECT * FROM wechat_refunds WHERE order_id=$1',[order.id])).rows[0],receipt=(await db.query('SELECT * FROM wechat_payment_receipts WHERE order_id=$1',[order.id])).rows[0];
 if(!r || !receipt)fail('退款缺少原支付来源',503);validateRefund(data,p,r,receipt);
 const old=(await db.query('SELECT * FROM wechat_refund_receipts WHERE order_id=$1',[order.id])).rows[0];if(old){if(old.refund_id!==data.refund_id)fail('重复退款标识不一致',503);return true;}
 if(order.status!=='REFUNDING')fail('订单当前不在退款处理中',409);
 await lockWallets(db,[order.buyer_id,order.seller_id]);await assertWalletIntegrity(db,[order.buyer_id,order.seller_id]);
 await db.query('INSERT INTO wechat_refund_receipts(order_id,refund_id,amount,success_at,proof_hash) VALUES($1,$2,$3,$4,$5)',[order.id,data.refund_id,r.amount,data.success_time,hash(JSON.stringify(data))]);
 const amount=Number(r.amount);
 if(Number(order.payment_withdrawable))await restore(db,order.buyer_id,order.id,'purchase',Number(order.payment_withdrawable));
 await entry(db,order.seller_id,'sale-refunded',order.id,[0,-Number(order.price),0,0]);
 await entry(db,order.buyer_id,'purchase-refunded',order.id,[Number(order.payment_spendable),0,0,Number(order.payment_withdrawable)]);
 await entry(db,order.buyer_id,'wechat-order-refunded',order.id,[-amount,0,0,0]);
 await transition(db,order,'REFUNDED',{id:'system',role:'system'},'wechat-refund-completed','微信已确认本订单原路退款成功',{refunded_at:order.server_now,dispute_status:'resolved'});
 await db.query("UPDATE goods SET stock=stock+1,status='off-shelf',off_shelf_reason=CASE WHEN off_shelf_reason='admin-review' THEN 'admin-review' ELSE 'refund-review' END,updated_at=now() WHERE id=$1",[order.good_id]);
 await notifyOrder(db,order,'refunded','微信原路退款已确认，到账时间以支付渠道为准');return true;
}
export async function refundWechatOrder(db,order){
 const p=await attempt(db,order.id),client=await provider();let r=(await db.query('SELECT * FROM wechat_refunds WHERE order_id=$1',[order.id])).rows[0];
 assertPaymentClient(p,client);
 if(!r){r=(await db.query('INSERT INTO wechat_refunds(order_id,out_refund_no,amount) VALUES($1,$2,$3) RETURNING *',[order.id,order.id.replaceAll('-',''),p.amount])).rows[0];}
 let result;
 try{result=await client.queryRefund(r.out_refund_no);}catch(error){if(error.channelCode!=='RESOURCE_NOT_EXISTS' && error.channelCode!=='REFUND_NOT_EXIST')throw error;result=await client.refund({outTradeNo:p.out_trade_no,outRefundNo:r.out_refund_no,amount:Number(r.amount)});}
 if((result.status || result.refund_status)==='SUCCESS')return finishWechatRefund(db,order,result);
 if((result.status || result.refund_status)!=='PROCESSING')fail('退款渠道异常或已关闭，保留冻结并等待核查',503);
 return false;
}
export async function wechatNotification(headers,raw,kind){
 const event=(await provider()).decodeNotification(headers,raw);
 if(kind==='payment' && event.eventType!=='TRANSACTION.SUCCESS' || kind==='refund' && event.eventType!=='REFUND.SUCCESS')return true;
 if(event.data.mchid!==process.env.WECHAT_PAY_MCH_ID)fail('微信通知商户不匹配',403);
 const lookup=kind==='payment'?'SELECT order_id FROM wechat_payments WHERE out_trade_no=$1':'SELECT order_id FROM wechat_refunds WHERE out_refund_no=$1';
 const reference=kind==='payment'?event.data.out_trade_no:event.data.out_refund_no;
 const found=(await pool.query(lookup,[reference])).rows[0];if(!found)fail('微信通知没有对应的本地订单',404);
 return transaction(async db=>{const order=await lockOrder(db,found.order_id,{quota:kind!=='payment'});return kind==='payment'?confirmWechatPayment(db,order,event.data):finishWechatRefund(db,order,event.data);});
}
