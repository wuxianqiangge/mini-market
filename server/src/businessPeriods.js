// Read-only period totals. Money stays in minor-unit decimal strings throughout.
export async function businessPeriod(db,start,end,paid){
 const {rows}=await db.query(`WITH bounds AS (
  SELECT ($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') lo,(($2::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai') hi
 ) SELECT
  (SELECT coalesce(sum(r.amount),0)::text FROM wechat_payment_receipts r,bounds b WHERE r.success_at>=b.lo AND r.success_at<b.hi) "wechatPaid",
  (SELECT coalesce(sum(o.payment_spendable+o.payment_withdrawable-coalesce(p.amount,0)),0)::text FROM orders o LEFT JOIN wechat_payment_receipts p ON p.order_id=o.id,bounds b WHERE o.paid_at>=b.lo AND o.paid_at<b.hi) "pointsPaid",
  (SELECT coalesce(sum(r.amount),0)::text FROM wechat_refund_receipts r,bounds b WHERE r.success_at>=b.lo AND r.success_at<b.hi) "wechatRefunded",
  (SELECT coalesce(sum(o.payment_spendable+o.payment_withdrawable-coalesce(p.amount,0)),0)::text FROM orders o LEFT JOIN wechat_payment_receipts p ON p.order_id=o.id,bounds b WHERE o.status='REFUNDED' AND o.refunded_at>=b.lo AND o.refunded_at<b.hi) "pointsRefunded",
  (SELECT coalesce(sum(round(p.amount::numeric*54/10000)),0)::text FROM orders o JOIN wechat_payment_receipts p ON p.order_id=o.id,bounds b
    WHERE o.status='COMPLETED' AND o.completed_at>=b.lo AND o.completed_at<b.hi AND NOT EXISTS(SELECT 1 FROM wechat_refund_receipts r WHERE r.order_id=o.id)) "wechatFee",
  (SELECT coalesce(sum(w.amount),0)::text FROM withdrawals w,bounds b WHERE w.created_at>=b.lo AND w.created_at<b.hi) "withdrawalRequested"`,[start,end]);
 const v=rows[0];return {...v,platformProfit:String(BigInt(paid.fee)-BigInt(v.wechatFee))};
}
