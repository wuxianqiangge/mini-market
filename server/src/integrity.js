import {databaseAccountingChecks} from './accountingChecks.js';
import { pool } from './db.js';
import { fail } from './security.js';
import { businessLedgerIssues,platformAccounting } from './platformAccounting.js';

// Caller must lock the affected wallets before making any money changes.
async function accountIssues(db, ids = null) {
  return db.query(`WITH checks AS (
    SELECT u.id user_id,u.nickname,u.public_no,
      w.user_id IS NULL missing_wallet,
      (w.spendable IS DISTINCT FROM coalesce(l.spendable,0)
       OR w.sale_frozen IS DISTINCT FROM coalesce(l.sale,0)
       OR w.withdrawal_frozen IS DISTINCT FROM coalesce(l.withdrawal,0)
       OR w.withdrawable IS DISTINCT FROM coalesce(l.available,0)) ledger_mismatch,
      w.sale_frozen IS DISTINCT FROM coalesce(o.reserved,0) sale_mismatch,
      w.withdrawal_frozen IS DISTINCT FROM coalesce(r.reserved,0) withdrawal_mismatch,
      w.withdrawable IS DISTINCT FROM coalesce(lots.remaining,0) lot_mismatch,
      EXISTS(SELECT 1 FROM withdrawals pw WHERE pw.user_id=u.id AND pw.payout_channel='wechat' AND pw.status='paid'
        AND NOT EXISTS(SELECT 1 FROM payout_attempts pa JOIN payout_receipts pr ON pr.reference=pa.id AND pr.kind='transfer' AND pr.state='SUCCESS'
          WHERE pa.withdrawal_id=pw.id AND pa.user_id=pw.user_id AND pa.net=pw.net AND pa.status='SUCCESS' AND pa.transfer_bill_no=pw.payout_reference))
      OR EXISTS(SELECT 1 FROM payout_attempts pa JOIN payout_receipts pr ON pr.reference=pa.id AND pr.kind='transfer' AND pr.state='SUCCESS'
        WHERE pa.user_id=u.id AND pa.send_disabled) payout_mismatch,
      (w.spendable<(SELECT coalesce(sum(consumption_offset),0) FROM active_wechat_offsets WHERE user_id=u.id)
       OR w.withdrawable<(SELECT coalesce(sum(income_offset),0) FROM active_wechat_offsets WHERE user_id=u.id)
       OR EXISTS(SELECT 1 FROM income_lots il JOIN active_wechat_income_holds h ON h.lot_id=il.id WHERE h.user_id=u.id GROUP BY il.id,il.remaining HAVING sum(h.amount)>il.remaining)) payment_hold_mismatch,
      EXISTS(SELECT 1 FROM orders p LEFT JOIN ledger paid ON paid.user_id=p.buyer_id AND paid.kind='purchase' AND paid.reference=p.id
        WHERE (p.buyer_id=u.id OR p.seller_id=u.id) AND p.paid_at IS NOT NULL
        AND (paid.id IS NULL OR p.payment_spendable<>-paid.spendable_delta OR p.payment_withdrawable<>-paid.withdrawable_delta)) payment_source_mismatch
    FROM users u LEFT JOIN wallets w ON w.user_id=u.id
    LEFT JOIN LATERAL (SELECT sum(spendable_delta) spendable,sum(sale_frozen_delta) sale,
      sum(withdrawal_frozen_delta) withdrawal,sum(withdrawable_delta) available
      FROM ledger WHERE user_id=u.id) l ON true
    LEFT JOIN LATERAL (SELECT sum(price) reserved FROM orders
      WHERE seller_id=u.id AND status IN ('WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING')) o ON true
    LEFT JOIN LATERAL (SELECT sum(amount) reserved FROM withdrawals
      WHERE user_id=u.id AND status IN ('pending','processing','unknown','failed')) r ON true
    LEFT JOIN LATERAL (SELECT sum(remaining) remaining FROM income_lots WHERE user_id=u.id) lots ON true
    WHERE ($1::uuid[] IS NULL OR u.id=ANY($1::uuid[]))
  ) SELECT *,count(*) OVER() issue_count FROM checks
    WHERE missing_wallet OR ledger_mismatch OR sale_mismatch OR withdrawal_mismatch OR payment_source_mismatch OR lot_mismatch OR payment_hold_mismatch OR payout_mismatch
    LIMIT 100`, [ids]);
}
export async function assertWalletIntegrity(db, ids) {
  const { rows } = await accountIssues(db, ids);
  const business=await businessLedgerIssues(db,ids);
  if (rows.length || business.rows.length) {
    console.error('Wallet integrity mismatch', rows.map((row) => row.user_id).join(','));
    fail('积分记录需要核对，暂时无法交易或提现，请联系管理员', 503);
  }
}
async function computeIntegrityReport(db) {
    const accounts = await accountIssues(db);
    const fees = await db.query(`SELECT w.id,u.public_no user_no,u.nickname,w.public_no withdrawal_no,count(*) OVER() count FROM withdrawals w JOIN users u ON u.id=w.user_id
      WHERE fee<>((amount*fee_bps+5000)/10000) OR amount<>fee+net
      OR (status='paid' AND (payout_reference IS NULL OR settled_at IS NULL)) LIMIT 100`);
    const accountIssueCount = Number(accounts.rows[0]?.issue_count || 0);
    const withdrawalIssueCount = Number(fees.rows[0]?.count||0);
    const payments=await db.query("SELECT id,public_no,count(*) OVER() count FROM orders WHERE paid_at IS NOT NULL AND payment_spendable+payment_withdrawable<>price LIMIT 100");
    const orderIssueCount=Number(payments.rows[0]?.count||0);
    const business=await businessLedgerIssues(db),platform=await platformAccounting(db);
    const sourceExceptions=await db.query(`SELECT u.nickname,u.public_no,coalesce(a.amount,0)::text adjustment_minor,coalesce(s.amount,0)::text initial_minor
      FROM users u LEFT JOIN (SELECT user_id,sum(amount) amount FROM admin_corrections GROUP BY user_id) a ON a.user_id=u.id
      LEFT JOIN (SELECT user_id,sum(consumption+income) amount FROM point_sources GROUP BY user_id) s ON s.user_id=u.id
      WHERE coalesce(a.amount,0)<>0 OR coalesce(s.amount,0)<>0 ORDER BY u.public_no LIMIT 100`);
    const businessIssueCount=Number(business.rows[0]?.issue_count || 0);
    const internalOk=accountIssueCount===0&&withdrawalIssueCount===0&&orderIssueCount===0&&businessIssueCount===0&&platform.ok;
    return {internalOk,sourceReviewRequired:!platform.cashBacked,checkedAt: new Date().toISOString(), ok: accountIssueCount === 0 && withdrawalIssueCount === 0 && orderIssueCount===0 && businessIssueCount===0 && platform.ok && platform.cashBacked,
      platform,sourceExceptions:sourceExceptions.rows.map(r=>({...r,userCode:'U'+String(r.public_no).padStart(6,'0')})),businessIssueCount,businessIssues:business.rows.map(({issue_count,...row})=>row),
      accountIssueCount, withdrawalIssueCount, orderIssueCount,withdrawalIssues:fees.rows,orderIssues:payments.rows,
      accounts: accounts.rows.map(({ issue_count, ...row }) => ({...row,userCode:'U'+String(row.public_no).padStart(6,'0')})) };
}

const accountingChecks=databaseAccountingChecks({pool,compute:computeIntegrityReport});
export const integrityReport=options=>accountingChecks.report(options);
export const startIntegrityCheck=()=>accountingChecks.start();
export const integrityCheckStatus=()=>accountingChecks.status();

export const cachedIntegrityReport=()=>accountingChecks.cached();
