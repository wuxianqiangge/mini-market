import {displayCode} from './workspace.js';
import { pool,transaction } from './db.js';
import { fail,requireId } from './security.js';
import { controls } from './controls.js';
import { tradeLimit,withdrawalLimit,evaluateSignals } from './riskPolicy.js';
import {lockBuyerTrade,assertCancelPurchaseAllowed} from './cancelGuard.js';
export async function checkTrade(db,user,amount,operation,orderId=null){
  const p=await controls(db);
  // Serialize cross-product daily quota checks without introducing a users/wallet lock inversion.
  await lockBuyerTrade(db,user.id);
  if(!p.orders_open)fail('平台暂时暂停新下单及支付',503);
  await assertCancelPurchaseAllowed(db,user.id,p);
  const {rows}=await db.query(`SELECT extract(epoch FROM(clock_timestamp()-u.created_at))/86400 age,
    coalesce((SELECT sum(price) FROM orders WHERE buyer_id=u.id AND (paid_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' OR (status='PENDING_PAYMENT' AND (payment_expires_at IS NULL OR payment_expires_at>clock_timestamp()) AND created_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')) AND ($2::uuid IS NULL OR id<>$2)),0) daily FROM users u WHERE id=$1`,[user.id,orderId]);
  const reason=tradeLimit({ageDays:Number(rows[0].age),amountMinor:amount,dailyMinor:Number(rows[0].daily)},p);if(reason)fail(reason,409);
  return p;
}
export async function markRisk(db,order){
  if((await db.query('SELECT 1 FROM risk_reviews WHERE order_id=$1',[order.id])).rowCount)return;
  const p=await controls(db);
  const {rows}=await db.query(`SELECT
    (SELECT count(*) FROM orders WHERE buyer_id=$2 AND seller_id=$1 AND paid_at>clock_timestamp()-interval '24 hours' AND status NOT IN ('REFUNDED','CANCELLED')) reciprocal,
    (SELECT count(*) FROM orders WHERE buyer_id=$1 AND seller_id=$2 AND paid_at>clock_timestamp()-interval '24 hours' AND status NOT IN ('REFUNDED','CANCELLED')) pairs,
    (b.last_network_hash<>'' AND b.last_network_hash=s.last_network_hash) same_ip,
    b.created_at>clock_timestamp()-interval '1 day' AND $4>0 AND $3>=($4*8/10) new_high
    FROM users b JOIN users s ON s.id=$2 WHERE b.id=$1`,[order.buyer_id,order.seller_id,order.price,p.new_trade_max]);
  const result=evaluateSignals({sameIp:rows[0].same_ip,reciprocalCount:Number(rows[0].reciprocal),pairCount:Number(rows[0].pairs)+(order.paid_at?0:1),newHighValue:rows[0].new_high},p);
  for(const item of result.reasons)await db.query('INSERT INTO risk_events(order_id,user_id,code,hold,note) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[order.id,order.seller_id,item.code,item.hold,item.note]);
  if(result.hold){await db.query('UPDATE orders SET risk_hold=true WHERE id=$1',[order.id]);order.risk_hold=true;}
}
export async function checkWithdrawal(db,user,amount){
  const p=await controls(db,{lock:true});if(!p.withdrawals_open)fail('平台暂时暂停提现',503);
  const {rows}=await db.query(`SELECT coalesce(sum(amount),0) daily,count(*) count FROM withdrawals WHERE user_id=$1 AND created_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`,[user.id]);
  const reason=withdrawalLimit({amountMinor:amount,dailyMinor:Number(rows[0].daily),dailyCount:Number(rows[0].count)},p);if(reason)fail(reason,409);
  const holds=await db.query('SELECT 1 FROM orders WHERE (buyer_id=$1 OR seller_id=$1) AND risk_hold LIMIT 1',[user.id]);
  if(holds.rows.length)fail('关联交易需要人工审核，暂时无法提现',409);
  return p;
}
export async function riskQueue(query=new URLSearchParams()){
 const status=query.get('status') || 'unreviewed',page=Number(query.get('page') || 0);
 if(!['unreviewed','all'].includes(status)||!Number.isSafeInteger(page)||page<0||page>100000)fail('风险筛选参数无效');
 const {rows}=await pool.query(`SELECT r.*,o.public_no order_no,o.buyer_id,o.seller_id,o.price,o.status,o.risk_hold,b.nickname buyer_nickname,b.public_no buyer_no,s.nickname seller_nickname,s.public_no seller_no,(v.order_id IS NOT NULL AND NOT o.risk_hold) reviewed FROM risk_events r JOIN orders o ON o.id=r.order_id JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id LEFT JOIN risk_reviews v ON v.order_id=r.order_id WHERE ($1='all' OR v.order_id IS NULL OR o.risk_hold) ORDER BY (v.order_id IS NULL) DESC,o.risk_hold DESC,r.created_at,r.id LIMIT 51 OFFSET $2`,[status,page*50]);
 return {items:rows.slice(0,50).map(r=>({...r,orderCode:displayCode('MM',r.order_no),buyerCode:displayCode('U',r.buyer_no),sellerCode:displayCode('U',r.seller_no)})),hasMore:rows.length>50,page};
}

export async function reviewRisk(id,actor,note){
  requireId(id);if(typeof note!=='string' || !note.trim())fail('请填写风控核查理由');
  return transaction(async db=>{const found=(await db.query('SELECT good_id FROM orders WHERE id=$1',[id])).rows[0];if(!found)fail('订单不存在',404);
    await db.query('SELECT id FROM goods WHERE id=$1 FOR UPDATE',[found.good_id]);
    await db.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[id]);
    await db.query('UPDATE orders SET risk_hold=false WHERE id=$1',[id]);
    await db.query('INSERT INTO risk_reviews(order_id,actor,note) VALUES($1,$2,$3) ON CONFLICT(order_id) DO UPDATE SET actor=EXCLUDED.actor,note=EXCLUDED.note,reviewed_at=now()',[id,actor,note.trim()]);
    await db.query('INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,$2,$3,$4)',[actor,'risk-reviewed',id,{note:note.trim()}]);return true;});
}
