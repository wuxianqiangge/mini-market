import { transaction } from './db.js';
import { fail } from './security.js';
export async function rules(db) {
  return (await db.query('SELECT payment_minutes,shipping_hours,refund_hours,refund_response_hours,receipt_days,lock_scope FROM market_rules WHERE id=1')).rows[0];
}
export async function saveRules(body, actor) {
  for (const [key, min, max] of [['payment_minutes',0,60],['refund_hours',0,336],['receipt_days',0,30]]) {
    if (!Number.isInteger(body[key]) || body[key]<min || body[key]>max) fail('订单期限超出允许范围');
  }
  if(body.refund_response_hours!==undefined && (!Number.isInteger(body.refund_response_hours) || body.refund_response_hours<0 || body.refund_response_hours>168))fail('卖家退款处理时限须为0至168小时');
  if (!['inventory','listing'].includes(body.lock_scope)) fail('锁定方式无效');
  return transaction(async (db) => {
    const responseHours=body.refund_response_hours ?? (await rules(db)).refund_response_hours;
    await db.query('UPDATE market_rules SET payment_minutes=$1,shipping_hours=least($2,168),refund_hours=$2,receipt_days=$3,lock_scope=$4,refund_response_hours=$5 WHERE id=1', [body.payment_minutes,body.refund_hours,body.receipt_days,body.lock_scope,responseHours]);
    await db.query('INSERT INTO rule_audit(actor,settings) VALUES($1,$2)', [actor,JSON.stringify(body)]);
    return rules(db);
  });
}
