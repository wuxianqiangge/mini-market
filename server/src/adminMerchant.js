import {pool,transaction} from './db.js';
import {fail,requireId} from './security.js';
import {businessSummary,platformFeeSummary} from './businessMetrics.js';
import {merchantRules,validateMerchantRules} from './merchantRules.js';
import {quotaSummary} from './merchantQuota.js';
export async function merchantBusiness(userId){
 requireId(userId);
 return transaction(async db=>{
   if(!(await db.query('SELECT id FROM users WHERE id=$1',[userId])).rowCount)fail('用户不存在',404);
   return {stats:(await businessSummary(db,[userId])).get(userId),permission:await quotaSummary(db,userId)};
 },true);
}
export const businessFees=()=>transaction(db=>platformFeeSummary(db),true);
export const getMerchantRules=()=>merchantRules(pool);
export async function merchantDiagnostics(){
 return transaction(async db=>({
   tasks:(await db.query('SELECT kind,checked_at,checked_count::text,repaired_count::text,next_cycle_at FROM merchant_reconcile_state ORDER BY kind')).rows,
   anomalies:(await db.query(`SELECT o.public_no::text order_no,u.public_no::text seller_no FROM business_order_projection p JOIN orders o ON o.id=p.order_id
     JOIN users u ON u.id=p.seller_id WHERE p.shipping_anomaly ORDER BY p.seller_id,p.order_id LIMIT 50`)).rows,
 }),true);
}
export async function saveMerchantRules(body,actor){
 if(typeof body.expectedRevision!=='string'||!/^\d{1,19}$/.test(body.expectedRevision))fail('请先读取商家规则');
 if(typeof body.reason!=='string' || !body.reason.trim()||!body.reason.trim())fail('请填写修改依据');
 return transaction(async db=>{
   await db.query('SELECT id FROM merchant_rules WHERE id=1 FOR UPDATE');
   const before=await merchantRules(db);if(before.revision!==body.expectedRevision)fail('商家规则已更新，请重新读取',409);
   const n=validateMerchantRules(body,before);
   if((n.reviewsEnabled||n.rankingEnabled)&&!(await db.query("SELECT bool_and(ready) ready FROM merchant_job_state")).rows[0].ready)fail('历史经营统计尚未补算完成',409);
   await db.query(`UPDATE merchant_rules SET revision=revision+1,quota_enabled=$1,reviews_enabled=$2,ranking_enabled=$3,
     initial_limit=$4,upgrade_sales_minor=$5,rating_weight=$6,speed_weight=$7 WHERE id=1`,[n.quotaEnabled,n.reviewsEnabled,n.rankingEnabled,n.initialLimit,n.upgradeSalesMinor,n.ratingWeight,n.speedWeight]);
   await db.query("INSERT INTO platform_audit(actor,action,details) VALUES($1,'merchant-rules-updated',$2)",[actor,{before,next:n,reason:body.reason.trim()}]);
   return merchantRules(db);
 });
}
