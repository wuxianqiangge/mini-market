// Daily, resumable source/projection comparison. Uses no financial mutations,
// no external calls and no full-table aggregates on the request path.
export async function reconcileMerchantBatch(db,{limit=100,budgetMs=1000}={}){
 const start=Date.now();let processed=0,repaired=0;
 const task=(await db.query(`SELECT * FROM merchant_reconcile_state WHERE next_cycle_at<=clock_timestamp()
   ORDER BY checked_at NULLS FIRST,kind LIMIT 1 FOR UPDATE`)).rows[0];
 if(!task)return {processed,repaired,status:'idle'};
 if(!(await db.query('SELECT bool_and(ready) ready FROM merchant_job_state')).rows[0].ready)return {processed,repaired,status:'backfill'};
 const config={orders:['orders','business_order_projection','order_id','apply_order_business_metrics'],withdrawals:['withdrawals','business_withdrawal_projection','withdrawal_id','apply_withdrawal_business_metrics'],reviews:['order_reviews','review_score_projection','review_id','apply_review_score']}[task.kind];
 const [source,projection,key,fn]=config;
 // Fixed order, all sources first, as in historical backfill. Never advance past skipped records.
 // Review originals are immutable and deliberately lack UPDATE permission.
 // Their score calculation serializes on the summary and re-reads moderation
 // there; locking these immutable sources is unnecessary and would require
 // weakening their runtime privileges. Mutable orders/withdrawals still lock first.
 const sourceLock=task.kind==='reviews'?'':' FOR UPDATE';
 const rows=(await db.query(`SELECT id FROM ${source} WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2${sourceLock}`,[task.cursor_id,limit])).rows;
 let cursor=task.cursor_id;
 for(const {id} of rows){
  if(Date.now()-start>=budgetMs)break;
  const before=(await db.query(`SELECT to_jsonb(p) value FROM ${projection} p WHERE ${key}=$1`,[id])).rows[0]?.value;
  await db.query(`SELECT ${fn}($1)`,[id]);
  const after=(await db.query(`SELECT to_jsonb(p) value FROM ${projection} p WHERE ${key}=$1`,[id])).rows[0]?.value;
  if(JSON.stringify(before)!==JSON.stringify(after))repaired++;
  processed++;cursor=id;
 }
 const complete=rows.length<limit&&processed===rows.length;
 await db.query(`UPDATE merchant_reconcile_state SET cursor_id=$2,next_cycle_at=CASE WHEN $3 THEN clock_timestamp()+interval '1 day' ELSE next_cycle_at END,
   checked_at=clock_timestamp(),checked_count=checked_count+$4,repaired_count=repaired_count+$5 WHERE kind=$1`,[task.kind,complete?null:cursor,complete,processed,repaired]);
 return {processed,repaired,status:complete?'complete':'continuing',kind:task.kind};
}
