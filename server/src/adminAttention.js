import {pool} from './db.js';
import {startIntegrityCheck,integrityCheckStatus} from './integrity.js';
let cached,running,version=0;
export function invalidateAdminAttention(){cached=null;version++;}
async function counts(){
 if(cached && Date.now()-cached.at<10000)return cached.value;
 const generation=version;
 if(!running || running.version!==generation){const entry={version:generation,promise:null};entry.promise=(async()=>{
  const {rows}=await pool.query(`SELECT
   (SELECT count(*)::text FROM withdrawals WHERE status IN ('pending','processing','unknown','failed')) withdrawals,
   (SELECT count(*)::text FROM orders WHERE dispute_status='open' AND refund_stage<>'pending_seller') complaints,
   (SELECT count(DISTINCT r.order_id)::text FROM risk_events r JOIN orders o ON o.id=r.order_id LEFT JOIN risk_reviews v ON v.order_id=r.order_id WHERE o.risk_hold OR (r.hold AND v.order_id IS NULL)) risks,
   (SELECT count(*)::text FROM order_job_failures f JOIN orders o ON o.id=f.order_id WHERE o.status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING')) jobs`);
  if(generation===version)cached={at:Date.now(),value:rows[0]};return rows[0];
 })().finally(()=>{if(running===entry)running=null;});running=entry;}
 return running.promise;
}
export async function adminAttention({check=false}={}){
 const [value,accounting]=await Promise.all([counts(),(check?startIntegrityCheck():integrityCheckStatus()).catch(()=>({ok:false,unavailable:true,running:false,stale:true,checkedAt:null}))]);
 return {...value,accounting,checkedAt:new Date().toISOString()};
}
