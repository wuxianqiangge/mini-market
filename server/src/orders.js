import {requireCurrentLegal,requireTradingConsents} from './legal.js';
import {requireGoodsVisible} from './goodsVisibility.js';
import { requireVerifiedPhone } from './phone.js';
import {refundRequestPatch,escalateRefund} from './refundNegotiation.js';
import { randomUUID } from 'node:crypto';
import { pool,transaction } from './db.js';
import { fail,requireId,requireProfile,idempotent,hash } from './security.js';
import { minor,lockWallets,entry } from './money.js';
import { assertWalletIntegrity } from './integrity.js';
import { controls } from './controls.js';
import { assertAccountAllowed } from './operations.js';
import { checkTrade,markRisk } from './risk.js';
import {lockBuyerTrade,recordBuyerCancellation,resetBuyerCancellations} from './cancelGuard.js';
import { allocate,restore,income } from './settlements.js';
import { rules } from './rules.js';
import { transition,participant,ACTIVE_STATES } from './orderStateMachine.js';
import { verifyPaymentClosure } from './paymentChannels.js';
import {lockOrder as locked,notifyOrder as notify} from './orderAccess.js';
import {refundWechatOrder,queryWechatOrder} from './wechatOrders.js';
import {returnListingStock} from './merchantQuota.js';
const system={id:'system',role:'system'};
async function event(db,id,actor,action,note='',from=null,to=null) {
  await db.query('INSERT INTO order_events(order_id,actor,action,note,from_state,to_state) VALUES($1,$2,$3,$4,$5,$6)',[id,actor,action,note,from,to]);
}
const due=(value,now)=>value && new Date(value)<=new Date(now);
const later=(now,amount,milliseconds)=>new Date(new Date(now).getTime()+amount*milliseconds);
async function cancelLocked(db,order,actor,reason) {
  if(order.status!=='PENDING_PAYMENT') fail('只能取消待支付订单',409);
  if(actor.role==='buyer')await lockBuyerTrade(db,order.buyer_id);
  if(!await verifyPaymentClosure(db,order,reason))return false;
  await transition(db,order,'CANCELLED',actor,'cancelled',reason,{cancelled_at:order.server_now});
  if(actor.role==='buyer')await recordBuyerCancellation(db,order.buyer_id,await controls(db));
  await returnListingStock(db,order.good_id,1);
  await notify(db,order,'cancelled',reason);return true;
}
export async function checkout(user,body,key,extension={}) {
 await requireGoodsVisible();
 requireCurrentLegal(user);
  requireProfile(user);
  await requireVerifiedPhone(user);
  const goodId=requireId(body.goodId),expectedPrice=minor(body.expectedPriceMinor);
  return transaction(db=>idempotent(db,user,extension.context?'reserve-commission-order-v1':'reserve-order-v2',key,{goodId,expectedPrice,...(extension.context||{})},async()=>{
    const good=(await db.query('SELECT g.*,u.nickname,u.avatar FROM goods g JOIN users u ON u.id=g.seller_id WHERE g.id=$1 FOR UPDATE OF g',[goodId])).rows[0];
    if(!good) fail('商品已下架或不存在',404);
    if(good.seller_id===user.id) fail('不能购买自己发布的商品');
    if(good.status!=='on-sale')fail('商品已下架或无可售库存',409);
    if(!good.stock) fail('商品已被锁定或售罄',409);
    if(Number(good.price)!==expectedPrice) fail('商品价格已变化，请刷新后重新确认',409);
    await extension.beforeCreate?.(db,good);
    const {buyer,seller}=await requireTradingConsents(db,user.id,good.seller_id);
    const policy=await rules(db);
    for(const accountId of [user.id,good.seller_id].sort())await assertAccountAllowed(db,accountId,'trading');
    await checkTrade(db,user,Number(good.price),'checkout');
    await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id]);
    const unpaid=await db.query("SELECT count(*) count FROM orders WHERE buyer_id=$1 AND status='PENDING_PAYMENT' AND (payment_expires_at IS NULL OR payment_expires_at>clock_timestamp())",[user.id]);
    if(Number(unpaid.rows[0].count)>=3) fail('最多保留3个待支付订单，请先处理已有订单',429);
    const occupied=await db.query('SELECT buyer_id FROM orders WHERE good_id=$1 AND status=ANY($2::text[])',[goodId,ACTIVE_STATES]);
    if(occupied.rows.some(order=>order.buyer_id===user.id)) fail('已有有效订单，请到订单页继续处理',409);
    if(policy.lock_scope==='listing' && occupied.rows.length) fail('此商品已有有效订单',409);
    const id=randomUUID(),snapshot={title:good.name,image:good.images[0],seller:seller.public_profile_at?seller.nickname:'藏家'+seller.public_no,buyerName:buyer.public_profile_at?buyer.nickname:'藏家'+buyer.public_no,category:good.category};
    await db.query(`INSERT INTO orders(id,good_id,buyer_id,seller_id,price,snapshot,status,category,policy,payment_expires_at)
      VALUES($1,$2,$3,$4,$5,$6,'PENDING_PAYMENT',$7,$8,CASE WHEN $9::integer=0 THEN NULL ELSE clock_timestamp()+$9*interval '1 minute' END)`,[id,goodId,user.id,good.seller_id,good.price,snapshot,good.category,JSON.stringify(policy),policy.payment_minutes]);
    await markRisk(db,{id,buyer_id:user.id,seller_id:good.seller_id,price:good.price,paid_at:null});
    await db.query('UPDATE goods SET stock=stock-1,updated_at=now() WHERE id=$1',[goodId]);
    await event(db,id,user.id,'reserved',policy.payment_minutes===0?'占用1只库存，请及时支付':`占用1只库存，${policy.payment_minutes}分钟内支付`,null,'PENDING_PAYMENT');
    await extension.afterCreate?.(db,{id,seller_id:good.seller_id,buyer_id:user.id});
    return {ok:true,order:{id,status:'PENDING_PAYMENT',category:good.category,priceMinor:Number(good.price)}};
  }));
}
export async function pay(user,id,body) {
 requireCurrentLegal(user);
  requireProfile(user);
  await requireVerifiedPhone(user);
  const choice=body.paymentChoice;
  if(!['CONSUMPTION','WITHDRAWABLE'].includes(choice)) fail('请选择消费积分或可提现积分');
  const result=await transaction(async db=>{
    const order=await locked(db,id,{quota:true}),actor=participant(order,user.id);
    if(actor.role!=='buyer') fail('只有买家可以支付',403);
    if(order.paid_at){if(['REFUNDING','REFUNDED'].includes(order.status)) fail('订单已进入退款，不能重新支付',409);if(order.payment_choice!==choice) fail('订单已使用其他积分类型支付',409);return {ok:true,alreadyPaid:true};}
    if(choice==='CONSUMPTION' && process.env.CONSUMPTION_POINTS_ENABLED!=='true')fail('消费积分已停用，请选择微信付款或交易收益');
    if(order.status!=='PENDING_PAYMENT') fail('订单已关闭',409);
    if(due(order.payment_expires_at,order.server_now)){await cancelLocked(db,order,system,'支付超时，已核对积分渠道并释放库存');return {ok:false,reason:'expired'};}
    if(order.payment_channel!=='POINTS') fail('该订单已发起微信付款，不能改扣积分；请先核对或取消后重新下单',409);
    await requireTradingConsents(db,user.id,order.seller_id);
    for(const accountId of [user.id,order.seller_id].sort())await assertAccountAllowed(db,accountId,'trading');
    const p=await checkTrade(db,user,Number(order.price),'pay',order.id);
    await markRisk(db,order);if(order.risk_hold)return {riskBlocked:true};
    await lockWallets(db,[user.id,order.seller_id]);await assertWalletIntegrity(db,[user.id,order.seller_id]);
    const now=(await db.query('SELECT clock_timestamp() now')).rows[0].now;
    if(due(order.payment_expires_at,now)){await cancelLocked(db,order,system,'支付超时，已核对积分渠道并释放库存');return {ok:false,reason:'expired'};}
    const amount=Number(order.price),spendable=choice==='CONSUMPTION'?amount:0,available=choice==='WITHDRAWABLE'?amount:0;
    if(available)await allocate(db,user.id,available,'purchase',id);
    await entry(db,user.id,'purchase',id,[-spendable,0,0,-available]);
    await entry(db,order.seller_id,'sale-reserved',id,[0,amount,0,0]);
    await transition(db,order,'WAITING_DELIVERY',actor,'paid',`付款类型 ${choice}，金额 ${amount/100}`,{
      payment_spendable:spendable,payment_withdrawable:available,payment_choice:choice,paid_at:now,
      ship_due_at:later(now,order.policy.shipping_hours,3600000),refund_eligible_at:later(now,order.policy.refund_hours,3600000)});
    await resetBuyerCancellations(db,user.id);
    await markRisk(db,order);
    await notify(db,order,'paid','订单已付款，请卖家尽快发货；买家可在约定时间后申请未发货退款');
    return {ok:true,paymentChoice:choice};
  });
  if(result.riskBlocked)fail('交易触发风险审核，未扣积分，请联系管理员',409);
  return result;
}
export async function cancel(user,id) {
  return transaction(async db=>{const order=await locked(db,id,{quota:true}),actor=participant(order,user.id);
    if(actor.role!=='buyer') fail('只有买家可以取消',403);
    if(order.status==='CANCELLED') return true;
    return cancelLocked(db,order,actor,'买家取消，已核对渠道并释放库存');});
}
export async function ship(user,id,body) {
  const proofHash=hash('seller-confirmed:'+id);
  return transaction(async db=>{
    const order=await locked(db,id),actor=participant(order,user.id);
    if(actor.role!=='seller') fail('只有卖家可以提交交付',403);
    if(order.risk_hold)fail('该订单风险审核中，暂不能确认发货',409);
    if(order.status==='DELIVERED')return true;
    if(order.status!=='WAITING_DELIVERY') fail('只有已支付且无纠纷的订单可以交付',409);
    await db.query('INSERT INTO delivery_evidence(id,order_id,seller_id,game,game_server,recipient,description,images,evidence_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[randomUUID(),id,user.id,'','','','卖家本人确认已交付（仅操作标记，不是交付凭证）',JSON.stringify([]),proofHash]);
    await transition(db,order,'DELIVERED',actor,'delivered','卖家确认已交付',{tracking:'',shipped_at:order.server_now,receipt_due_at:order.policy.receipt_days===0?null:later(order.server_now,order.policy.receipt_days,86400000)});
    await notify(db,order,'delivered',order.policy.receipt_days===0?'卖家确认已交付，请买家核实后手动确认':`卖家确认已交付，无纠纷时${order.policy.receipt_days}天后自动确认`);return true;
  });
}
async function settleLocked(db,order,actor,action,note='') {
  if(order.status!=='DELIVERED' && !(order.status==='DISPUTED' && actor.role==='admin' && order.dispute_from_status==='DELIVERED')) fail('订单当前不能结算',409);
  const p=await controls(db);if(!p.settlements_open || order.risk_hold)fail('结算已暂停，等待管理员审核',409);
  await lockWallets(db,[order.seller_id]);await assertWalletIntegrity(db,[order.seller_id]);
  await entry(db,order.seller_id,'sale-completed',order.id,[0,-Number(order.price),0,Number(order.price)]);
  await income(db,order.seller_id,order,p.cooling_days);
  await transition(db,order,'COMPLETED',actor,action,note,{completed_at:order.server_now,dispute_status:order.dispute_status==='open'?'resolved':order.dispute_status});
  await notify(db,order,'completed','交易完成，收益在冷静期内不可购买或提现，解锁后方可使用');
}
export async function receipt(user,id) {
  return transaction(async db=>{const order=await locked(db,id),actor=participant(order,user.id);
    if(actor.role!=='buyer') fail('只有订单买家可以确认交付',403);
    if(order.status==='COMPLETED') return true;
    if(order.status!=='DELIVERED') fail('订单未交付或处于纠纷/退款状态，不能确认',409);
    await settleLocked(db,order,actor,'buyer-confirmed');return true;});
}
export async function dispute(user,id,body) {
  if(!['refund','complaint'].includes(body.kind) || typeof body.reason!=='string' || !body.reason.trim() || body.reason.length>1000) fail('请填写1–1000字申请原因');
  return transaction(async db=>{const order=await locked(db,id),actor=participant(order,user.id);
    if(actor.role!=='buyer') fail('只有买家可以申请纠纷处理',403);
    if(body.disputeRevision!==undefined && body.disputeRevision!==order.dispute_revision){if(order.status==='DISPUTED' && body.disputeRevision===order.dispute_revision-1 && body.kind===order.dispute_kind && body.reason.trim()===order.dispute_reason)return true;fail('订单申请已更新，请刷新后重新操作',409);}
    if(order.status==='DISPUTED') return true;
    if(!['WAITING_DELIVERY','DELIVERED'].includes(order.status)) fail('订单当前不能申请纠纷处理',409);
    if(body.kind==='refund' && order.status!=='WAITING_DELIVERY')fail('订单已发货，旧的未发货退款申请已失效；如有问题请重新提交投诉',409);
    if(process.env.REFUND_NEGOTIATION_ENABLED==='false' && body.kind==='refund')fail('退款申请维护中，请稍后重试；紧急问题可提交投诉',503);
    const pending=body.kind==='refund' && order.status==='WAITING_DELIVERY';
    const patch=pending?refundRequestPatch(order,body.reason.trim()):{dispute_status:'open',dispute_from_status:order.status,dispute_kind:body.kind,dispute_reason:body.reason.trim(),dispute_at:order.server_now,refund_stage:'platform_review'};
    await transition(db,order,'DISPUTED',actor,pending?'refund-requested':'dispute-open',body.reason.trim(),{...patch,dispute_revision:order.dispute_revision+1});
    await notify(db,order,pending?'refund-requested':'dispute-open',pending?'买家申请未发货退款，等待卖家处理；该订单暂停发货和结算':'交易进入平台审核，自动确认与结算已暂停');return true;});
}
export async function resolveDispute(id,action,note,adminId,expectedRevision=null) {
  if(!['refund','settle','intervene','resume-delivery'].includes(action) || typeof note!=='string' || !note.trim()) fail('请填写处理决定和说明');
  const actor={id:adminId,role:'admin'};
  return transaction(async db=>{const order=await locked(db,id,{quota:true});
    if(action==='refund' && ['REFUNDING','REFUNDED'].includes(order.status) || action==='settle' && order.status==='COMPLETED') return true;
    if(expectedRevision!==null && expectedRevision!==order.dispute_revision)fail('申请已更新，请刷新订单后重新核查',409);
    if(order.status!=='DISPUTED') fail('此订单不在纠纷状态',409);
    if(action==='intervene'){
      if(order.refund_stage!=='pending_seller')fail('订单已在平台审核中',409);
      await escalateRefund(db,order,actor,note.trim(),'admin');return true;
    }
    if(action==='resume-delivery'){
      if(order.refund_stage==='pending_seller')fail('请先介入审核并填写交付核查依据',409);
      await db.query('INSERT INTO delivery_evidence(id,order_id,seller_id,game,game_server,recipient,description,images,evidence_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(order_id) DO NOTHING',[randomUUID(),id,order.seller_id,'','','','管理员核实交付：'+note.trim(),JSON.stringify([]),hash(note.trim())]);
      await transition(db,order,'DELIVERED',actor,'admin-delivery-verified',note.trim(),{dispute_status:'resolved',shipped_at:order.shipped_at || order.server_now,receipt_due_at:order.policy.receipt_days===0?null:later(order.server_now,order.policy.receipt_days,86400000)});
      await notify(db,order,'admin-delivery-verified','平台已核实交付，恢复待收货并重新给予完整确认期限');return true;
    }
    if(order.refund_stage==='pending_seller')fail('申请仍待卖家处理，请先选择平台介入',409);
    if(action==='refund'){
      await transition(db,order,'REFUNDING',actor,'refund-approved',note.trim(),{refund_stage:'approved'});
      await notify(db,order,'refunding',order.payment_channel==='WECHAT'?'后台已批准退款，微信原路退款处理中':'后台已批准退款，积分原路退款处理中');
    } else await settleLocked(db,order,actor,'dispute-settled',note.trim());return true;});
}
async function refundLocked(db,order) {
  if(order.status!=='REFUNDING') fail('订单不在退款处理中',409);
  if(order.payment_channel==='WECHAT')return refundWechatOrder(db,order);
  await lockWallets(db,[order.buyer_id,order.seller_id]);await assertWalletIntegrity(db,[order.buyer_id,order.seller_id]);
  if(Number(order.payment_spendable)+Number(order.payment_withdrawable)!==Number(order.price)) fail('原支付来源异常',503);
  await entry(db,order.seller_id,'sale-refunded',order.id,[0,-Number(order.price),0,0]);
  if(Number(order.payment_withdrawable))await restore(db,order.buyer_id,order.id,'purchase',Number(order.payment_withdrawable));
  await entry(db,order.buyer_id,'purchase-refunded',order.id,[Number(order.payment_spendable),0,0,Number(order.payment_withdrawable)]);
  await transition(db,order,'REFUNDED',system,'refund-completed','按不可修改的原支付流水退回原积分类型',{refunded_at:order.server_now,dispute_status:'resolved'});
  await db.query("UPDATE goods SET stock=stock+1,status='off-shelf',off_shelf_reason=CASE WHEN off_shelf_reason='admin-review' THEN 'admin-review' ELSE 'refund-review' END,updated_at=now() WHERE id=$1",[order.good_id]);
  await notify(db,order,'refunded','退款已完成，积分原路退回；商品下架待卖家核查');
}
export async function processDueOrders({limit=50,budgetMs=45000,now=Date.now}={}) {
  limit=Math.min(50,Math.max(1,Math.trunc(limit)));budgetMs=Math.min(45000,Math.max(1,budgetMs));
  const started=now();
  // The indexed schedule is maintained by state-change triggers. Normal channel
  // PROCESSING results rotate too; they are not fabricated job failures.
  const {rows}=await pool.query(`SELECT s.order_id id FROM order_worker_schedule s JOIN orders o ON o.id=s.order_id
    WHERE s.next_check_at<=statement_timestamp()
      AND NOT EXISTS(SELECT 1 FROM order_job_failures f WHERE f.order_id=o.id AND f.retry_at>statement_timestamp()) AND (
      (o.status='PENDING_PAYMENT' AND (o.payment_expires_at<=statement_timestamp() OR (o.payment_channel='WECHAT' AND EXISTS(SELECT 1 FROM wechat_payments p WHERE p.order_id=o.id AND p.next_check_at<=statement_timestamp())))) OR o.status='REFUNDING' OR
      (o.status='DISPUTED' AND o.refund_stage='pending_seller' AND o.refund_response_due_at<=statement_timestamp()) OR
      (o.status='DELIVERED' AND NOT o.risk_hold AND o.receipt_due_at<=statement_timestamp() AND EXISTS(SELECT 1 FROM delivery_evidence e WHERE e.order_id=o.id)
       AND coalesce((SELECT (settings->>'settlements_open')::boolean FROM platform_controls WHERE id=1),false))
    ) ORDER BY s.next_check_at,s.order_id LIMIT $1`,[limit]);
  let checked=0,failed=0,budgetExceeded=false;
  for(const {id} of rows){
    if(now()-started>=budgetMs){budgetExceeded=true;break;}
    try{await transaction(async db=>{
      const order=await locked(db,id,{quota:true});
      const scheduled=(await db.query('SELECT next_check_at FROM order_worker_schedule WHERE order_id=$1 FOR UPDATE',[id])).rows[0];
      // Another worker or an interactive action may have completed/rescheduled it
      // while this invocation was waiting for the existing order lock.
      if(!scheduled || !due(scheduled.next_check_at,order.server_now))return;
      if((await db.query('SELECT 1 FROM order_job_failures WHERE order_id=$1 AND retry_at>clock_timestamp()',[id])).rows.length)return;
      if(now()-started>=budgetMs){budgetExceeded=true;return;}
      let action;
      if(order.status==='PENDING_PAYMENT' && due(order.payment_expires_at,order.server_now))action=()=>cancelLocked(db,order,system,'支付超时，已核对支付渠道并释放库存');
      else if(order.status==='PENDING_PAYMENT' && order.payment_channel==='WECHAT'){
        if(!(await db.query('SELECT 1 FROM wechat_payments WHERE order_id=$1 AND next_check_at<=clock_timestamp()',[id])).rows.length)return;
        action=()=>queryWechatOrder(db,order);
      }
      else if(order.status==='REFUNDING')action=()=>refundLocked(db,order);
      else if(order.status==='DISPUTED' && order.refund_stage==='pending_seller' && due(order.refund_response_due_at,order.server_now))action=()=>escalateRefund(db,order,system,'卖家处理退款超时，自动转平台审核','timeout');
      else if(order.status==='DELIVERED' && !order.risk_hold && due(order.receipt_due_at,order.server_now))action=()=>settleLocked(db,order,system,'automatic-receipt');
      if(!action)return;
      checked++;await action();
      // Terminal/state changes remove or replace their schedule via the trigger.
      // Remaining channel work gets a minute delay and moves behind untouched jobs.
      await db.query(`UPDATE order_worker_schedule SET next_check_at=greatest(clock_timestamp()+interval '1 minute',
        coalesce((SELECT next_check_at FROM wechat_payments WHERE order_id=$1),'-infinity'::timestamptz))
        WHERE order_id=$1 AND EXISTS(SELECT 1 FROM orders WHERE id=$1 AND status IN ('PENDING_PAYMENT','REFUNDING'))`,[id]);
      await db.query('DELETE FROM order_job_failures WHERE order_id=$1',[id]);
    });}catch(error){failed++;const code=String(error.code || error.status || error.name).slice(0,40);console.error('Order processing failed',id,code);
      try{await pool.query(`INSERT INTO order_job_failures(order_id,last_code) VALUES($1,$2) ON CONFLICT(order_id) DO UPDATE SET attempts=order_job_failures.attempts+1,last_code=EXCLUDED.last_code,updated_at=now(),retry_at=now()+least(3600,120*power(2,least(order_job_failures.attempts,5))) * interval '1 second'`,[id,code]);}catch{console.error('Unable to persist order retry',id);}
    }
    if(budgetExceeded)break;
  }
  return {checked,failed,candidates:rows.length,stopReason:budgetExceeded?'time-budget':checked>=limit?'item-limit':'caught-up'};
}
