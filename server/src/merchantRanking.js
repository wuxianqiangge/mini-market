import {pool} from './db.js';
import {fail} from './security.js';
import {merchantRules} from './merchantRules.js';
import {businessSummary} from './businessMetrics.js';
import {reviewSummaries} from './reviews.js';
import {merchantScore} from './merchantScore.js';
export async function rankingVersion(db,{generation}={}){
 if(generation!==undefined&&!/^[1-9]\d{0,18}$/.test(generation))fail('榜单版本无效');
 const r=(await db.query("SELECT id::text,as_of,policy_revision::text FROM merchant_rank_generations WHERE status='ready' AND ($1::bigint IS NULL OR id=$1) ORDER BY id DESC LIMIT 1",[generation||null])).rows[0];
 if(!r&&generation)throw Object.assign(Error('推荐榜单已更新，请刷新列表'),{status:409,publicCode:'CATALOG_VERSION_EXPIRED'});
 return r?{id:r.id,asOf:r.as_of,policyRevision:r.policy_revision}:null;
}
export async function buildRankingBatch(db,{limit=500,budgetMs=2000,now=new Date()}={}){
 const started=Date.now();limit=Math.min(500,Math.max(1,Math.trunc(limit)));budgetMs=Math.min(2000,Math.max(1,budgetMs));
 if(!(await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended('merchant-ranking-build',0)) locked")).rows[0].locked)return {status:'busy',processed:0};
 // Retire at most 500 rows; do not create another generation until cleanup completes.
 const retiring=(await db.query("SELECT id FROM merchant_rank_generations WHERE status='retiring' ORDER BY id LIMIT 1 FOR UPDATE")).rows[0];
 if(retiring){const n=await db.query('DELETE FROM merchant_rank_entries WHERE (generation,seller_id) IN (SELECT generation,seller_id FROM merchant_rank_entries WHERE generation=$1 LIMIT $2)',[retiring.id,limit]);if(n.rowCount<limit)await db.query('DELETE FROM merchant_rank_generations WHERE id=$1',[retiring.id]);return {status:'cleaning',processed:n.rowCount};}
 const rules=await merchantRules(db);if(!rules.rankingEnabled)return {status:'disabled',processed:0};
 if(!(await db.query("SELECT ready FROM merchant_job_state WHERE kind='orders'")).rows[0]?.ready)return {status:'backfill',processed:0};
 let gen=(await db.query("SELECT * FROM merchant_rank_generations WHERE status='building' FOR UPDATE")).rows[0];
 if(!gen){
   const latest=(await db.query("SELECT * FROM merchant_rank_generations WHERE status='ready' ORDER BY id DESC LIMIT 1")).rows[0];
   if(latest&&String(latest.policy_revision)===rules.revision&&+now-+latest.as_of<900000)return {status:'fresh',generation:String(latest.id),processed:0};
   gen=(await db.query("INSERT INTO merchant_rank_generations(status,policy_revision,policy,as_of) VALUES('building',$1,$2,$3) RETURNING *",[rules.revision,{ratingWeight:rules.ratingWeight,speedWeight:rules.speedWeight},now])).rows[0];
 }
 const rows=(await db.query(`SELECT u.id,u.closed_at,EXISTS(SELECT 1 FROM goods WHERE seller_id=u.id) has_goods,
   EXISTS(SELECT 1 FROM account_restrictions WHERE user_id=u.id AND active AND scope IN ('listing','trading')) OR
   EXISTS(SELECT 1 FROM orders WHERE seller_id=u.id AND risk_hold) restricted
   FROM users u WHERE ($1::uuid IS NULL OR u.id>$1) ORDER BY u.id LIMIT $2`,[gen.cursor_id,limit])).rows;
 const ids=rows.filter(u=>u.has_goods).map(u=>u.id),stats=await businessSummary(db,ids,{asOf:new Date(gen.as_of)}),reviews=await reviewSummaries(db,ids);
 let processed=0,cursor=gen.cursor_id;
 for(const u of rows){if(Date.now()-started>=budgetMs)break;if(!u.has_goods){cursor=u.id;processed++;continue;}const r=reviews.get(u.id),b=stats.get(u.id),sample={reviewCount:r.count,reviewSum:r.sum,shipCount:b.shipping30Count,shipMs:b.shipping30Ms};
   const score=u.closed_at||u.restricted?0:merchantScore(sample,gen.policy);
   await db.query(`INSERT INTO merchant_rank_entries(generation,seller_id,score,rating_score,speed_score,review_count,review_sum,ship_count,ship_ms)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,[gen.id,u.id,score,merchantScore(sample,{ratingWeight:100,speedWeight:0}),merchantScore(sample,{ratingWeight:0,speedWeight:100}),r.count,r.sum,b.shipping30Count,b.shipping30Ms]);
   cursor=u.id;processed++;
 }
 const complete=rows.length<limit&&processed===rows.length;
 await db.query("UPDATE merchant_rank_generations SET cursor_id=$2,status=CASE WHEN $3 THEN 'ready' ELSE status END,published_at=CASE WHEN $3 THEN clock_timestamp() ELSE published_at END WHERE id=$1",[gen.id,cursor,complete]);
 if(complete)await db.query("UPDATE merchant_rank_generations SET status='retiring' WHERE status='ready' AND id NOT IN (SELECT id FROM merchant_rank_generations WHERE status='ready' ORDER BY id DESC LIMIT 2)");
 return {status:complete?'ready':'building',generation:String(gen.id),processed};
}
export async function adminMerchantRanking(query){
 const page=Number(query.get('page')||0);if(!Number.isSafeInteger(page)||page<0||page>10000)fail('榜单分页无效');
 const version=await rankingVersion(pool);if(!version)return {items:[],hasMore:false,page,version:null};
 const rows=(await pool.query(`SELECT r.*,u.nickname,u.public_no,u.closed_at,
   CASE WHEN r.review_count>0 THEN round(r.review_sum::numeric/r.review_count,1)::text END average_score
   FROM merchant_rank_entries r JOIN users u ON u.id=r.seller_id
   WHERE generation=$1 ORDER BY score DESC,seller_id LIMIT 51 OFFSET $2`,[version.id,page*50])).rows;
 return {items:rows.slice(0,50),hasMore:rows.length>50,page,version};
}
