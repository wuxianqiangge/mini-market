import { randomUUID } from 'node:crypto';
import { transaction } from './db.js';
import { fail, requireId, requireProfile, idempotent } from './security.js';
import { assertWalletIntegrity } from './integrity.js';
import { checkWithdrawal } from './risk.js';
import { assertAccountAllowed } from './operations.js';
import { withdrawalDecision } from './withdrawalWorkflow.js';
import { allocate,restore } from './settlements.js';
import { minor, lockWallets, entry } from './money.js';
import {lockWithdrawalContext} from './withdrawalLock.js';
import {payoutConfiguration,checkPayoutAmount} from './payoutPolicy.js';
import {currentPayoutAuthorization} from './payoutAuthorization.js';
import {assertPayoutReview} from './payoutReview.js';
import {assertWithdrawalSources} from './payoutSources.js';
export { minor } from './money.js';
export { checkout, ship, receipt } from './orders.js';

export function withdrawalAmounts(amount,feeBps){
  const fee=Math.floor((amount*feeBps+5000)/10000),net=amount-fee;
  if(net<1)fail('扣除手续费后到账金额须至少为0.01积分，请提高提现金额');
  return {fee,net};
}
export async function withdraw(user, body, key) {
  requireProfile(user);
  const amount = minor(body.amountMinor, 1);
  return transaction((db) => idempotent(db, user, 'withdrawal', key, { amount }, async () => {
    await assertAccountAllowed(db,user.id,'withdrawal');
    await lockWallets(db, [user.id]);
    await assertWalletIntegrity(db, [user.id]);
    const policy=await checkWithdrawal(db,user,amount);
    const feeBps=policy.withdraw_fee_bps;
    if((body.expectedFeeBps===undefined?1500:body.expectedFeeBps)!==feeBps)fail('提现手续费已调整，请刷新后重新确认',409);
    const {fee,net}=withdrawalAmounts(amount,feeBps);
    const payout=payoutConfiguration();
    const automatic=payout.enabled&&policy.payout_auto_enabled!==false;
    if(automatic){
      const reason=checkPayoutAmount(net,payout);if(reason)fail(reason,409);
      const authorization=await currentPayoutAuthorization(db,user.id);
      if(!authorization||authorization.status!=='TAKING_EFFECT'||authorization.openid!==user.openid||!authorization.checked_at||Date.now()-new Date(authorization.checked_at)>30000)fail('请先开通微信收款，并刷新收款授权状态',409);
    }
    const id = randomUUID();
    await allocate(db,user.id,amount,'withdrawal',id,{maxLots:200,validate:roots=>assertWithdrawalSources(db,user.id,amount,roots)});
    await db.query('INSERT INTO withdrawals(id,user_id,amount,fee,net,fee_bps,payout_channel) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, user.id, amount, fee, net,feeBps,automatic?'wechat':'manual']);
    await entry(db, user.id, 'withdrawal-reserved', id, [0, 0, amount, -amount]);
    return { ok: true, request: { id, amountMinor: amount, feeMinor: fee, netMinor: amount - fee,feeBps } };
  }));
}
export async function processWithdrawal(id, action, note, actor, evidence = '', review = null) {
  requireId(id);
  if (typeof note !== 'string' || !note.trim() || (action==='paid' && note.length>200)) fail('必须填写处理说明或打款凭证');
  note=note.trim();
  return transaction(async (db) => {
    const {withdrawal:request}=await lockWithdrawalContext(db,id);
    if(request.payout_channel==='wechat')fail('微信自动提现不能人工登记到账，请使用微信审核和查单入口',409);
    if((await db.query("SELECT 1 FROM payout_attempts a JOIN payout_receipts r ON r.reference=a.id AND r.kind='transfer' AND r.state='SUCCESS' WHERE a.withdrawal_id=$1 AND a.send_disabled LIMIT 1",[id])).rowCount)fail('原微信单已有到账回执，请核查是否重复付款，已禁止继续手工处理',409);
    if(action==='processing'&&review?.required)await assertPayoutReview(db,review.token,request);
    if (request.status === action && request.note === note) return true;
    const decision=withdrawalDecision(request.status,action,note,evidence);note=decision.note;
    if(action==='processing')await assertAccountAllowed(db,request.user_id,'withdrawal');
    await assertWalletIntegrity(db, [request.user_id]);
    if(action==='processing')await checkWithdrawalReview(db,request);
    if (action === 'paid') await entry(db, request.user_id, 'withdrawal-paid', id, [0, 0, -Number(request.amount), 0]);
    if(action==='rejected')await restore(db,request.user_id,id,'withdrawal',Number(request.amount));
    if (action === 'rejected') await entry(db, request.user_id, 'withdrawal-rejected', id, [0, 0, -Number(request.amount), Number(request.amount)]);
    await db.query(`UPDATE withdrawals SET status=$2,note=$3,payout_reference=CASE WHEN $2='paid' THEN $3 ELSE payout_reference END,
      settled_at=CASE WHEN $2 IN ('paid','rejected') THEN now() ELSE settled_at END WHERE id=$1`, [id, action, note]);
    await db.query('INSERT INTO admin_audit(actor,withdrawal_id,action,note,from_state,to_state,evidence) VALUES($1,$2,$3,$4,$5,$6,$7)', [actor, id, action, note,request.status,decision.status,decision.evidence]);
    return true;
  });
}

async function checkWithdrawalReview(db,request){
  const restrictions=await db.query("SELECT 1 FROM account_restrictions WHERE user_id=$1 AND scope='withdrawal' AND active",[request.user_id]);if(restrictions.rows.length)fail('账户提现受限，不能打款',403);
  const {rows}=await db.query("SELECT 1 FROM orders WHERE (buyer_id=$1 OR seller_id=$1) AND risk_hold LIMIT 1",[request.user_id]);
  if(rows.length)fail('关联交易风险未审核，不能打款',409);
  const settings=(await db.query('SELECT settings FROM platform_controls WHERE id=1')).rows[0].settings;
  if(!settings.withdrawals_open)fail('平台暂停提现执行',503);
}
