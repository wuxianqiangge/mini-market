// Only disposable/expired operational data. Business sources and dedupe keys stay.
// payout_authorizations, payout_attempts, payout_receipts and payout_limit_usage are financial evidence, never chat retention scopes.
export async function runBoundedRetention({batch,now=()=>performance.now(),maxBatches=10,budgetMs=2000}){
 const started=now();let batches=0,deleted=0,stopReason='caught-up';
 while(batches<maxBatches && now()-started<budgetMs){const r=await batch();batches++;deleted+=r.deleted || 0;if(r.skipped){stopReason='busy';break;}if(!r.atCapacity)break;}
 if(now()-started>=budgetMs)stopReason='time-budget';else if(batches>=maxBatches)stopReason='batch-limit';
 return {batches,deleted,stopReason};
}
const scopes=[
 ['conversation_preferences','updated_at',"updated_at<statement_timestamp()-interval '7 days' AND NOT EXISTS(SELECT 1 FROM messages m WHERE (m.sender_id=conversation_preferences.user_id AND m.recipient_id=conversation_preferences.peer_id) OR (m.sender_id=conversation_preferences.peer_id AND m.recipient_id=conversation_preferences.user_id))"],
 ['sessions','expires_at','expires_at<=statement_timestamp()'],
 ['searches','day',"day<CURRENT_DATE-35"],
 ['admin_login_attempts','created_at',"created_at<statement_timestamp()-interval '90 days'"],
 ['image_deletion_jobs','completed_at',"completed_at<statement_timestamp()-interval '30 days'"],
];
export function createDataRetention({transaction,now=()=>performance.now()}){
 return async function clean(){
  const queue=[...scopes],counts=Object.fromEntries(scopes.map(([name])=>[name,0]));
  const result=await runBoundedRetention({now,batch:async()=>{
   if(!queue.length)return {deleted:0,atCapacity:false};const [table,sort,where]=queue.shift();
   const r=await transaction(async db=>{
    await db.query("SET LOCAL statement_timeout='2s'");await db.query("SET LOCAL lock_timeout='1s'");
    const lock=await db.query('SELECT pg_try_advisory_xact_lock(1937003103) locked');if(!lock.rows[0].locked)return {skipped:true};
    const removed=await db.query(`WITH expired AS(SELECT ctid FROM ${table} WHERE ${where} ORDER BY ${sort} LIMIT 500 FOR UPDATE SKIP LOCKED) DELETE FROM ${table} WHERE ctid IN(SELECT ctid FROM expired)`);
    return {deleted:removed.rowCount};
   });
   counts[table]+=r.deleted || 0;if(r.deleted===500)queue.push([table,sort,where]);return {...r,atCapacity:queue.length>0};
  }});
  return {...result,counts};
 };
}
