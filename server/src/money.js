import { fail } from './security.js';
export function minor(value, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum || value > 100000000) fail('积分金额无效');
  return value;
}
export async function lockWallets(db, ids) {
  // Closing/restoring an account locks users before wallets. Acquire the same
  // FK-compatible user locks first, so a later ledger INSERT never waits on a
  // closing user while holding that user's wallet. Key-share permits normal
  // profile changes and concurrent payments; wallet locks still serialize money.
  await db.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR KEY SHARE', [ids]);
  await db.query('SELECT user_id FROM wallets WHERE user_id=ANY($1::uuid[]) ORDER BY user_id FOR UPDATE', [ids]);
}
export async function paymentHolds(db,userId){
 const {rows}=await db.query('SELECT coalesce(sum(consumption_offset),0) consumption,coalesce(sum(income_offset),0) income FROM active_wechat_offsets WHERE user_id=$1',[userId]);
 return {consumption:Number(rows[0].consumption),income:Number(rows[0].income)};
}
export async function entry(db, userId, kind, reference, delta) {
  const [spendable, sale, withdrawal, available] = delta;
  const { rowCount } = await db.query(`UPDATE wallets SET spendable=spendable+$2, sale_frozen=sale_frozen+$3,
    withdrawal_frozen=withdrawal_frozen+$4, withdrawable=withdrawable+$5
    WHERE user_id=$1 AND spendable+$2>=0 AND sale_frozen+$3>=0 AND withdrawal_frozen+$4>=0 AND withdrawable+$5>=0
    AND spendable+$2>=(SELECT coalesce(sum(consumption_offset),0) FROM active_wechat_offsets WHERE user_id=$1 AND (NOT $7::boolean OR order_id<>$6::uuid))
    AND withdrawable+$5>=(SELECT coalesce(sum(income_offset),0) FROM active_wechat_offsets WHERE user_id=$1 AND (NOT $7::boolean OR order_id<>$6::uuid))`,
  [userId, spendable, sale, withdrawal, available,reference,kind==='purchase']);
  if (!rowCount) fail('积分余额不足或冻结积分异常', 409);
  await db.query(`INSERT INTO ledger(user_id,kind,reference,spendable_delta,sale_frozen_delta,withdrawal_frozen_delta,withdrawable_delta)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [userId, kind, reference, ...delta]);
}
