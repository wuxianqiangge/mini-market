import test,{after} from 'node:test';import assert from 'node:assert/strict';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
const {pool,transaction}=await import('../../server/src/db.js');pool.options.onConnect=async db=>{await db.query('SET ROLE shop_runtime');};
const {reconcileMerchantBatch}=await import('../../server/src/merchantReconciliation.js');
after(async()=>{await pool.end();await seed.end();});
test('runtime role reconciles immutable review sources without UPDATE permission',async()=>{
 const states=(await seed.query('SELECT * FROM merchant_reconcile_state')).rows,jobs=(await seed.query('SELECT * FROM merchant_job_state')).rows;
 try{
  await seed.query('UPDATE merchant_job_state SET ready=true');
  await seed.query("UPDATE merchant_reconcile_state SET cursor_id=NULL,next_cycle_at=CASE WHEN kind='reviews' THEN now()-interval '1 day' ELSE now()+interval '1 day' END");
  assert.equal((await pool.query("SELECT has_table_privilege(current_user,'order_reviews','UPDATE') allowed")).rows[0].allowed,false);
  const result=await transaction(db=>reconcileMerchantBatch(db,{limit:2,budgetMs:2000}));assert.equal(result.kind,'reviews');assert.ok(result.processed<=2);
 }finally{
  for(const s of states)await seed.query('UPDATE merchant_reconcile_state SET cursor_id=$2,next_cycle_at=$3,checked_at=$4,checked_count=$5,repaired_count=$6 WHERE kind=$1',[s.kind,s.cursor_id,s.next_cycle_at,s.checked_at,s.checked_count,s.repaired_count]);
  for(const j of jobs)await seed.query('UPDATE merchant_job_state SET cursor_id=$2,ready=$3,updated_at=$4 WHERE kind=$1',[j.kind,j.cursor_id,j.ready,j.updated_at]);
 }
});
