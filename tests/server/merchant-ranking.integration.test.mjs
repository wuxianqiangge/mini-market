import test,{after} from 'node:test';import assert from 'node:assert/strict';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool,transaction}=await import('../../server/src/db.js');
const {buildRankingBatch,rankingVersion}=await import('../../server/src/merchantRanking.js');
const {runMerchantJobs}=await import('../../server/src/merchantJobs.js');
const original=(await pool.query('SELECT ranking_enabled FROM merchant_rules WHERE id=1')).rows[0];
after(async()=>{await pool.query('UPDATE merchant_rules SET ranking_enabled=$1 WHERE id=1',[original.ranking_enabled]);await pool.end();});
test('ranking resumes bounded batches, publishes atomically, pins policy and keeps two ready generations',async()=>{
 for(let i=0;i<100;i++){const r=await runMerchantJobs();if(!r.remaining)break;}
 await pool.query('UPDATE merchant_rules SET ranking_enabled=true WHERE id=1');
 let result=await transaction(db=>buildRankingBatch(db,{limit:2,budgetMs:2000}));
 assert.ok(result.processed<=2);if(result.status==='building')assert.equal((await pool.query("SELECT status FROM merchant_rank_generations WHERE id=$1",[result.generation])).rows[0].status,'building');
 for(let i=0;i<1000&&result.status!=='ready';i++)result=await transaction(db=>buildRankingBatch(db,{limit:500,budgetMs:2000}));
 assert.equal(result.status,'ready');const first=await rankingVersion(pool);assert.ok(first.id);
 const count=(await pool.query('SELECT count(*) n,count(DISTINCT seller_id) d FROM merchant_rank_entries WHERE generation=$1',[first.id])).rows[0];assert.equal(count.n,count.d);
 await pool.query('UPDATE merchant_rules SET revision=revision+1 WHERE id=1');
 for(let i=0;i<1000;i++){result=await transaction(db=>buildRankingBatch(db));if(result.status==='ready')break;}
 assert.equal((await rankingVersion(pool,{generation:first.id})).policyRevision,first.policyRevision);
 await pool.query('UPDATE merchant_rules SET revision=revision+1 WHERE id=1');
 for(let i=0;i<1000;i++){result=await transaction(db=>buildRankingBatch(db));if(result.status==='ready')break;}
 const counts=(await pool.query('SELECT status,count(*) n FROM merchant_rank_generations GROUP BY status')).rows;
 assert.ok(counts.every(r=>Number(r.n)<=(r.status==='ready'?2:1)));
 await assert.rejects(rankingVersion(pool,{generation:first.id}),e=>e.status===409&&e.publicCode==='CATALOG_VERSION_EXPIRED');
});
