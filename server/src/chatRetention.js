// One short transaction per run; business/financial records are never deleted.
export function createChatRetention({transaction}) {
 return async function cleanup({limit=500}={}) {
  if(!Number.isInteger(limit)||limit<1||limit>500)throw new Error('Chat cleanup batch must be 1–500');
  return transaction(async db=>{
   await db.query("SET LOCAL statement_timeout='3s'");
   const lock=await db.query('SELECT pg_try_advisory_xact_lock(1937003102) locked');
   if(!lock.rows[0].locked)return {skipped:true,deleted:0};
   const eligible=`m.created_at<=now()-interval '7 days'
    AND NOT EXISTS(SELECT 1 FROM commissions c LEFT JOIN commission_order_totals t ON t.commission_id=c.id WHERE
     ((c.owner_id=m.sender_id AND c.claim_user_id=m.recipient_id) OR (c.owner_id=m.recipient_id AND c.claim_user_id=m.sender_id))
     AND c.status='in_progress' AND coalesce(t.completed_count,0)<c.quantity)
    AND NOT EXISTS(SELECT 1 FROM orders o WHERE
     ((o.buyer_id=m.sender_id AND o.seller_id=m.recipient_id) OR (o.buyer_id=m.recipient_id AND o.seller_id=m.sender_id))
     AND (o.status NOT IN ('COMPLETED','CANCELLED','REFUNDED') OR o.dispute_status='open'
      OR coalesce(o.completed_at,o.cancelled_at,o.refunded_at,'infinity'::timestamptz)>now()-interval '7 days'))`;
   const candidates=await db.query(`SELECT m.id,m.sender_id,m.recipient_id FROM messages m WHERE ${eligible} ORDER BY m.created_at,m.id LIMIT $1`,[limit]);
   if(!candidates.rows.length)return {skipped:false,deleted:0,atCapacity:false};
   // Checkout locks its buyer before creating an order; message writes lock both
   // users in this same order. Recheck in a NEW statement after these locks.
   const participants=[...new Set(candidates.rows.flatMap(r=>[r.sender_id,r.recipient_id]))].sort();
   await db.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[participants]);
   const removed=await db.query(`DELETE FROM messages m WHERE m.id=ANY($1::bigint[]) AND ${eligible} RETURNING m.id,m.sender_id,m.recipient_id`,[candidates.rows.map(r=>String(r.id))]);
   // Keep the idempotency tombstone/hash, but remove its second copy of chat text.
   if(removed.rows.length)await db.query(`UPDATE request_keys SET result=jsonb_build_object('expired',true)
    WHERE kind='message' AND result->>'id'=ANY($1::text[])`,[removed.rows.map(r=>String(r.id))]);
   const users=new Set(removed.rows.flatMap(r=>[r.sender_id,r.recipient_id]));
   for(const userId of users)await db.query("SELECT pg_notify('market_realtime',$1)",[JSON.stringify({userId,kind:'chat',reset:true})]);
   return {skipped:false,deleted:removed.rowCount,atCapacity:removed.rowCount===limit};
  });
 };
}
