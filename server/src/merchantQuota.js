import {transaction} from './db.js';
import {fail,requireId} from './security.js';
import {merchantRules,validateMerchantPermission} from './merchantRules.js';
import {businessSummary} from './businessMetrics.js';
export async function lockMerchantQuota(db,sellerId){
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('merchant-quota:'||$1::text,0))",[sellerId]);
}
export async function lockQuotaForOrder(db,orderId){
 const r=(await db.query('SELECT seller_id FROM orders WHERE id=$1',[orderId])).rows[0];
 if(r)await lockMerchantQuota(db,r.seller_id);
}
export async function quotaSummary(db,sellerId){
 const r=(await db.query(`SELECT r.*,p.limit_override,p.level,p.revision permission_revision,coalesce(j.ready,false) stats_ready,
   (SELECT count(*) FROM goods WHERE seller_id=$1 AND status='on-sale' AND stock>0) active,
   (SELECT coalesce(sum(sold_minor),0)::text FROM business_user_days WHERE user_id=$1
    AND day BETWEEN (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-29 AND (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date) sold30_minor
   FROM merchant_rules r LEFT JOIN merchant_permissions p ON p.user_id=$1
   LEFT JOIN merchant_job_state j ON j.kind='orders' WHERE r.id=1`,[sellerId])).rows[0];
 return {limit:r.limit_override??r.initial_limit,override:r.limit_override??null,active:Number(r.active),level:r.level||'initial',revision:String(r.permission_revision??0),enabled:r.quota_enabled,
   initialLimit:r.initial_limit,upgradeSalesMinor:String(r.upgrade_sales_minor),upgradeEligible:r.stats_ready&&BigInt(r.sold30_minor)>BigInt(r.upgrade_sales_minor),statsReady:r.stats_ready};
}
export async function assertListingCapacity(db,sellerId,{goodId,nextStatus,nextStock}){
 if(nextStatus!=='on-sale'||nextStock<=0)return;
 if(goodId){const old=(await db.query('SELECT status,stock FROM goods WHERE id=$1 AND seller_id=$2',[goodId,sellerId])).rows[0];if(old?.status==='on-sale'&&old.stock>0)return;}
 const rules=await merchantRules(db);if(!rules.quotaEnabled)return;
 const p=(await db.query('SELECT limit_override FROM merchant_permissions WHERE user_id=$1',[sellerId])).rows[0];
 const count=Number((await db.query("SELECT count(*) n FROM goods WHERE seller_id=$1 AND status='on-sale' AND stock>0 AND ($2::uuid IS NULL OR id<>$2)",[sellerId,goodId||null])).rows[0].n);
 const limit=p?.limit_override??rules.initialLimit;
 if(count>=limit)fail(`同时在售上限为${limit}条，请先下架其他商品或联系管理员调整额度`,409);
}
export async function returnListingStock(db,goodId,amount=1){
 const good=(await db.query('SELECT * FROM goods WHERE id=$1 FOR UPDATE',[goodId])).rows[0];
 let keptOffShelf=good.status!=='on-sale'&&good.off_shelf_reason!=='out-of-stock';
 if(!keptOffShelf&&good.stock===0){
   try{await assertListingCapacity(db,good.seller_id,{goodId,nextStatus:'on-sale',nextStock:amount});}
   catch(e){if(e.status!==409)throw e;keptOffShelf=true;}
 }
 await db.query(`UPDATE goods SET stock=stock+$2,status=CASE WHEN $3 THEN 'off-shelf' ELSE status END,
   off_shelf_reason=CASE WHEN $3 AND (status='on-sale' OR off_shelf_reason='out-of-stock') THEN 'quota-review' ELSE off_shelf_reason END,updated_at=now() WHERE id=$1`,[goodId,amount,keptOffShelf]);
 return {keptOffShelf};
}
export async function saveMerchantPermission(userId,input,actor){
 requireId(userId);const body=validateMerchantPermission(input);
 return transaction(async db=>{
   await lockMerchantQuota(db,userId);
   const u=(await db.query('SELECT id,closed_at FROM users WHERE id=$1 FOR NO KEY UPDATE',[userId])).rows[0];if(!u)fail('用户不存在',404);if(u.closed_at)fail('用户已注销，请先恢复账号',409);
   await db.query('INSERT INTO merchant_permissions(user_id) VALUES($1) ON CONFLICT DO NOTHING',[userId]);
   const before=(await db.query('SELECT * FROM merchant_permissions WHERE user_id=$1 FOR UPDATE',[userId])).rows[0];
   if(String(before.revision)!==body.expectedRevision)fail('权限已变化，请刷新后重试',409);
   if(body.level==='intermediate'&&before.level!=='intermediate'){
     const q=await quotaSummary(db,userId);if(!q.statsReady)fail('历史经营统计仍在补算，请稍后审核',409);if(!q.upgradeEligible)fail('近30天有效销售额尚未超过升级门槛',409);
   }
   await db.query('UPDATE merchant_permissions SET level=$2,limit_override=$3,revision=revision+1 WHERE user_id=$1',[userId,body.level,body.limit]);
   await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'merchant-permission-updated',$2,$3)",[actor,userId,{before,level:body.level,limit:body.limit,reason:body.reason}]);
   return quotaSummary(db,userId);
 });
}
