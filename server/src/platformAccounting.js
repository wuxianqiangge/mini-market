// All aggregates stay decimal strings. Platform sums must never pass through Number.
export async function businessLedgerIssues(db,ids=null){
 return db.query(`WITH expected AS (SELECT * FROM expected_ledger_entries WHERE $1::uuid[] IS NULL OR user_id=ANY($1)),
 actual AS (SELECT * FROM ledger WHERE $1::uuid[] IS NULL OR user_id=ANY($1)),
 mismatches AS (SELECT coalesce(e.user_id,l.user_id) user_id,coalesce(e.reference,l.reference) reference,
   coalesce(e.kind,l.kind) kind,CASE WHEN l.id IS NULL THEN 'missing-entry' WHEN e.user_id IS NULL THEN 'unverified-entry' ELSE 'amount-mismatch' END issue,
   jsonb_build_array(l.spendable_delta::text,l.sale_frozen_delta::text,l.withdrawal_frozen_delta::text,l.withdrawable_delta::text) actual,
   jsonb_build_array(e.spendable_delta::text,e.sale_frozen_delta::text,e.withdrawal_frozen_delta::text,e.withdrawable_delta::text) expected
 FROM expected e FULL JOIN actual l ON e.user_id=l.user_id AND e.kind=l.kind AND e.reference=l.reference
 WHERE l.id IS NULL OR e.user_id IS NULL OR
 (e.spendable_delta,e.sale_frozen_delta,e.withdrawal_frozen_delta,e.withdrawable_delta) IS DISTINCT FROM
 (l.spendable_delta,l.sale_frozen_delta,l.withdrawal_frozen_delta,l.withdrawable_delta))
 SELECT m.*,u.nickname,u.public_no user_no,o.public_no order_no,w.public_no withdrawal_no,count(*) OVER() issue_count FROM mismatches m JOIN users u ON u.id=m.user_id LEFT JOIN orders o ON o.id=m.reference LEFT JOIN withdrawals w ON w.id=m.reference ORDER BY m.user_id,m.reference,m.kind LIMIT 100`,[ids]);
}
export async function platformAccounting(db){
 const {rows}=await db.query(`SELECT
 ((SELECT coalesce(sum(consumption+income),0) FROM point_sources)+(SELECT coalesce(sum(amount),0) FROM wechat_payment_receipts)+(SELECT coalesce(sum(amount),0) FROM admin_corrections))::text issued,
 (SELECT coalesce(sum(amount),0)::text FROM admin_corrections) admin_adjustments,
 (SELECT coalesce(sum(amount),0)::text FROM wechat_payment_receipts) wechat_paid,
 (SELECT coalesce(sum(amount),0)::text FROM wechat_refund_receipts) wechat_refunded,
 (SELECT coalesce(sum(consumption_offset+income_offset),0)::text FROM active_wechat_offsets) payment_held,
 (SELECT coalesce(sum(spendable),0)::text FROM wallets) consumption,
 (SELECT coalesce(sum(sale_frozen),0)::text FROM wallets) sale_frozen,
 (SELECT coalesce(sum(withdrawal_frozen),0)::text FROM wallets) withdrawal_frozen,
 (SELECT coalesce(sum(withdrawable),0)::text FROM wallets) income,
 (SELECT coalesce(sum(l.remaining-coalesce(h.amount,0)) FILTER(WHERE NOT l.held AND l.unlock_at<=now()),0)::text FROM income_lots l LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=l.id) h ON true) eligible,
 (SELECT coalesce(sum(l.remaining-coalesce(h.amount,0)) FILTER(WHERE NOT l.held AND (l.unlock_at>now() OR l.unlock_at IS NULL)),0)::text FROM income_lots l LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=l.id) h ON true) cooling,
 (SELECT coalesce(sum(l.remaining-coalesce(h.amount,0)) FILTER(WHERE l.held),0)::text FROM income_lots l LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=l.id) h ON true) risk_held,
 (SELECT coalesce(sum(amount),0)::text FROM withdrawals WHERE status='paid') withdrawn,
 (SELECT coalesce(sum(net),0)::text FROM withdrawals WHERE status='paid') net_paid,
 (SELECT coalesce(sum(fee),0)::text FROM withdrawals WHERE status='paid') fees,
 (SELECT coalesce(sum(spendable_delta+sale_frozen_delta+withdrawal_frozen_delta+withdrawable_delta),0)::text FROM ledger) ledger_total`);
 const value=rows[0],circulating=['consumption','sale_frozen','withdrawal_frozen','income'].reduce((sum,k)=>sum+BigInt(value[k]),0n);
 const cashSourceDifference=circulating-(BigInt(value.wechat_paid)-BigInt(value.wechat_refunded)-BigInt(value.withdrawn));
 const expected=BigInt(value.issued)-BigInt(value.withdrawn)-BigInt(value.wechat_refunded),difference=circulating-expected;
 return {...value,cashSourceDifference:String(cashSourceDifference),cashBacked:cashSourceDifference<=0n,circulating:String(circulating),expected:String(expected),difference:String(difference),ledgerDifference:String(circulating-BigInt(value.ledger_total)),ok:difference===0n && circulating===BigInt(value.ledger_total)};
}
