import {pool} from './db.js';
import {fail,requireId} from './security.js';

export const displayCode=(prefix,value)=>value?prefix+String(value).padStart(6,'0'):'';
export const ACTIVE=['PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'];
let cachedOverview;
let overviewRequest;let overviewVersion=0;
export function invalidateOverview(){cachedOverview=null;overviewVersion++;}
export async function overview(){
 if(cachedOverview && Date.now()-cachedOverview.at<15000)return cachedOverview.value;
 const version=overviewVersion;
 if(!overviewRequest || overviewRequest.version!==version){const entry={version,promise:null};entry.promise=(async()=>{
  const {rows}=await pool.query(`SELECT count(*)::text total,
   count(*) FILTER(WHERE status=ANY($1::text[]))::text active,
   count(*) FILTER(WHERE status='PENDING_PAYMENT')::text unpaid,
   count(*) FILTER(WHERE status='WAITING_DELIVERY')::text delivery,
   count(*) FILTER(WHERE status='DELIVERED')::text receipt,
   count(*) FILTER(WHERE dispute_status='open' AND refund_stage<>'pending_seller')::text complaints,
   count(*) FILTER(WHERE status='REFUNDING')::text refunding,
   count(*) FILTER(WHERE refund_stage='pending_seller')::text seller_refunds,
   count(*) FILTER(WHERE status='COMPLETED')::text completed,
   count(*) FILTER(WHERE status='CANCELLED')::text cancelled,
   count(*) FILTER(WHERE status='DISPUTED')::text disputed,
   count(*) FILTER(WHERE status='REFUNDED')::text refunded,
   coalesce(sum(price) FILTER(WHERE paid_at IS NOT NULL AND status=ANY($1::text[])),0)::text active_amount
   FROM orders`,[ACTIVE]);
  const value={...rows[0],checkedAt:new Date().toISOString(),cacheSeconds:15,
   independence:'从平台数据库读取，不依赖微信登录。不能自动判定小程序是否被微信冻结，请结合微信公众平台通知核查。'};
  if(version===overviewVersion)cachedOverview={at:Date.now(),value};return value;
 })().finally(()=>{if(overviewRequest===entry)overviewRequest=null;});overviewRequest=entry;}
 return overviewRequest.promise;
}
export async function userOrderSummary(userId){
 requireId(userId);
 const {rows}=await pool.query(`SELECT count(*)::text total,
  count(*) FILTER(WHERE buyer_id=$1)::text buying,count(*) FILTER(WHERE seller_id=$1)::text selling,
  count(*) FILTER(WHERE status=ANY($2::text[]))::text active,
  count(*) FILTER(WHERE dispute_status='open' AND refund_stage<>'pending_seller')::text complaints,
  coalesce(sum(price) FILTER(WHERE paid_at IS NOT NULL AND status=ANY($2::text[])),0)::text active_amount,
  count(*) FILTER(WHERE status='COMPLETED')::text completed,
  count(*) FILTER(WHERE status='REFUNDED')::text refunded
  FROM orders WHERE buyer_id=$1 OR seller_id=$1`,[userId,ACTIVE]);
 return rows[0];
}
