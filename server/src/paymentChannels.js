import {closeWechatOrder} from './wechatOrders.js';
import { fail } from './security.js';
export async function verifyPaymentClosure(db,order,reason) {
  if(order.payment_channel==='WECHAT')return closeWechatOrder(db,order,reason);
  // External channel orders must never be treated as unpaid based on local time alone.
  // No external channel can currently be initiated by the API.
  if(order.payment_channel!=='POINTS') fail('支付渠道尚未完成查询及关闭核验，订单保持锁定，请联系管理员',503);
  const entries=await db.query("SELECT id FROM ledger WHERE reference=$1 AND kind IN ('purchase','sale-reserved')",[order.id]);
  if(order.paid_at || entries.rows.length) fail('检测到支付记录，不能关闭或释放库存，请核对',503);
  await db.query("INSERT INTO payment_checks(order_id,channel,result,note) VALUES($1,'POINTS','CLOSED',$2)",[order.id,reason]);
  return true;
}
