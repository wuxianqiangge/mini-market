import { transaction } from './db.js';
import {buildRankingBatch} from './merchantRanking.js';
import {reconcileMerchantBatch} from './merchantReconciliation.js';
// One bounded batch per invocation; no request handler runs historical backfill.
export async function runMerchantJobs({limit=500,budgetMs=2000}={}) {
  limit=Math.min(500,Math.max(1,Math.trunc(limit)));budgetMs=Math.min(2000,Math.max(1,budgetMs));
  const invocationStarted=Date.now();
  const result=await transaction(async db=>{
    const lock=await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended('merchant-business-jobs',0)) locked");
    if(!lock.rows[0].locked)return {processed:0,remaining:true};
    const started=Date.now();let processed=0;
    for(const kind of ['orders','withdrawals']) {
      const state=(await db.query('SELECT * FROM merchant_job_state WHERE kind=$1 FOR UPDATE',[kind])).rows[0];
      if(state.ready)continue;
      // Do not SKIP LOCKED: advancing past a locked historical source would miss it forever.
      const requested=limit-processed;
      // Lock the complete bounded source set before touching shared summaries.
      // Otherwise A -> totals -> B can deadlock with a live B -> totals update.
      const ids=(await db.query(`SELECT id FROM ${kind} WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2 FOR UPDATE`,[state.cursor_id,requested])).rows;
      let cursor=state.cursor_id;
      for(const {id} of ids){
        if(Date.now()-started>=budgetMs)break;
        await db.query(`SELECT apply_${kind==='orders'?'order':'withdrawal'}_business_metrics($1)`,[id]);
        cursor=id;processed++;
      }
      const finished=ids.length<requested && cursor===ids.at(-1)?.id;
      await db.query('UPDATE merchant_job_state SET cursor_id=$2,ready=$3,updated_at=clock_timestamp() WHERE kind=$1',[kind,cursor,ids.length===0||finished]);
      // Do not retain order-summary locks while acquiring withdrawal source rows.
      // Different source families get separate transactions/invocations.
      break;
    }
    // Retention also bounded; source projections retain idempotency and lifetime totals.
    for(const table of ['business_user_days','business_fee_days'])await db.query(`DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE day<(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-89 LIMIT 500)`);
    const remaining=(await db.query('SELECT EXISTS(SELECT 1 FROM merchant_job_state WHERE NOT ready) remaining')).rows[0].remaining;
    const ranking=Date.now()-started<budgetMs&&processed<limit?await buildRankingBatch(db,{limit:limit-processed,budgetMs:Math.max(1,budgetMs-(Date.now()-started))}):{status:'deferred',processed:0};
    return {processed,remaining,ranking};
  });
  const remainingBudget=budgetMs-(Date.now()-invocationStarted),remainingItems=limit-result.processed-(result.ranking?.processed||0);
  // A new transaction releases source/shared locks before another source family.
  const audit=remainingBudget>0&&remainingItems>0?await transaction(async db=>{
    const lock=(await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended('merchant-business-jobs',0)) locked")).rows[0];
    return lock.locked?reconcileMerchantBatch(db,{limit:Math.min(100,remainingItems),budgetMs:remainingBudget}):{processed:0,status:'busy'};
  }):{processed:0,status:'deferred'};
  return {...result,audit};
}
