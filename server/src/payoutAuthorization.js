import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {fail,hash} from './security.js';
import {assertAccountAllowed} from './operations.js';
import {payoutConfiguration} from './payoutPolicy.js';
import {configuredWechatPayoutClient} from './wechatPayoutClient.js';
import {controls} from './controls.js';
// Query responses may omit transfer_scene_id. Identity is mandatory; a returned scene must match the immutable request.
export function authorizationMatches(r,a){return !!r&&r.out_authorization_no===a.out_authorization_no&&r.appid===a.appid&&r.openid===a.openid&&(r.transfer_scene_id===undefined||r.transfer_scene_id===a.scene_id)&&['WAIT_USER_CONFIRM','TAKING_EFFECT','CLOSED'].includes(r.state)&&(r.state!=='TAKING_EFFECT'||typeof r.authorization_id==='string'&&/^[A-Za-z0-9]{1,32}$/.test(r.authorization_id));}
export function payoutIdentity(){return {merchantId:process.env.WECHAT_PAY_MCH_ID,appId:process.env.WECHAT_APP_ID};}
export async function currentPayoutAuthorization(db,userId){const c=payoutConfiguration(),i=payoutIdentity();return (await db.query("SELECT * FROM payout_authorizations WHERE user_id=$1 AND merchant_id=$2 AND appid=$3 AND scene_id=$4 AND status<>'CLOSED' ORDER BY created_at DESC LIMIT 1",[userId,i.merchantId||'',i.appId||'',c.sceneId])).rows[0]||null;}
function view(a){return {status:a?.status||'none',checkedAt:a?.checked_at||null,...(a?.status==='WAIT_USER_CONFIRM'&&a.package_info?{parameters:{mchId:a.merchant_id,appId:a.appid,package:a.package_info}}:{})};}
export async function ownPayoutAuthorization(user){const c=payoutConfiguration();if(!c.enabled||(await controls(pool)).payout_auto_enabled===false)return {enabled:false,status:'disabled'};return {enabled:true,...view(await currentPayoutAuthorization(pool,user.id))};}
export async function applyAuthorizationResult(a,r,eventId){
 if(!authorizationMatches(r,a))fail('微信收款授权与当前账户不一致',503);
 return transaction(async db=>{
  await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[a.user_id]);
  const current=(await db.query('SELECT * FROM payout_authorizations WHERE id=$1 FOR UPDATE',[a.id])).rows[0];
  if(!current)fail('授权记录不存在',404);if(current.status==='CLOSED')return view(current);
  if(current.authorization_id&&r.authorization_id&&current.authorization_id!==r.authorization_id)fail('微信授权单号发生冲突，请人工核查',409);
  if(current.status==='TAKING_EFFECT'&&r.state==='WAIT_USER_CONFIRM')return view(current);
  const digest=hash(JSON.stringify(r)),id=eventId||'auth-'+a.out_authorization_no+'-'+digest;
  const receipt=await db.query("INSERT INTO payout_receipts(id,kind,reference,payload_hash,state) VALUES($1,'authorization',$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id",[id,a.id,digest,r.state]);
  if(!receipt.rowCount){const old=(await db.query('SELECT payload_hash FROM payout_receipts WHERE id=$1',[id])).rows[0];if(old.payload_hash!==digest)fail('授权回执冲突',409);await db.query('UPDATE payout_authorizations SET checked_at=now() WHERE id=$1',[a.id]);return view({...current,checked_at:new Date()});}
  const updated=(await db.query("UPDATE payout_authorizations SET status=$2,authorization_id=coalesce($3,authorization_id),package_info=CASE WHEN $2='WAIT_USER_CONFIRM' THEN coalesce($4,package_info) ELSE NULL END,checked_at=now(),closed_at=CASE WHEN $2='CLOSED' THEN now() ELSE closed_at END,error_code='' WHERE id=$1 RETURNING *",[a.id,r.state,r.authorization_id||null,r.package_info||null])).rows[0];return view(updated);
 });
}
export async function syncPayoutAuthorization(user,{force=false}={}){
 const a=await currentPayoutAuthorization(pool,user.id);if(!a)return ownPayoutAuthorization(user);
 const enabled=payoutConfiguration().enabled&&(await controls(pool)).payout_auto_enabled!==false;
 if(!force&&a.checked_at&&Date.now()-new Date(a.checked_at)<5000)return {enabled,...view(a)};
 const r=await (await configuredWechatPayoutClient()).queryAuthorization(a.out_authorization_no);return {enabled,...await applyAuthorizationResult(a,r)};
}
async function createAuthorizationAttempt(user,a){
 try{
  const r=await (await configuredWechatPayoutClient()).createAuthorization({outNo:a.out_authorization_no,openid:a.openid,name:'U'+String(user.public_no).padStart(6,'0')});
  if(r.out_authorization_no!==a.out_authorization_no||r.state!=='WAIT_USER_CONFIRM'||typeof r.package_info!=='string'||r.package_info.length>1024)fail('微信授权返回信息异常',503);
  return {enabled:true,...await applyAuthorizationResult(a,{...r,appid:a.appid,openid:a.openid,transfer_scene_id:a.scene_id})};
 }catch(e){await pool.query("UPDATE payout_authorizations SET status='unknown',error_code=$2 WHERE id=$1 AND status='creating' AND create_lease_token=$3",[a.id,e.channelCode||'UNKNOWN',a.create_lease_token]);throw e;}
 finally{await pool.query('UPDATE payout_authorizations SET create_lease_until=NULL,create_lease_token=NULL WHERE id=$1 AND create_lease_token=$2',[a.id,a.create_lease_token]);}
}
export async function beginPayoutAuthorization(user){
 const c=payoutConfiguration(),i=payoutIdentity();if(!c.enabled)fail('微信自动打款尚未开启',503);
 if((await controls(pool)).payout_auto_enabled===false)fail('新申请当前使用手工转账，无需开通微信自动收款',409);
 if(!i.merchantId||!i.appId)fail('微信打款配置不完整',503);
 const claimed=await transaction(async db=>{
  await assertAccountAllowed(db,user.id,'withdrawal');const a=await currentPayoutAuthorization(db,user.id);if(a)return {fresh:false,a};
  const id=randomUUID(),no='A'+id.replaceAll('-','').slice(0,31);
  return {fresh:true,a:(await db.query("INSERT INTO payout_authorizations(id,user_id,merchant_id,appid,openid,scene_id,out_authorization_no,create_lease_until,create_lease_token) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '90 seconds',$8) RETURNING *",[id,user.id,i.merchantId,i.appId,user.openid,c.sceneId,no,randomUUID()])).rows[0]};
 });
 if(!claimed.fresh){
  let state;try{state=await syncPayoutAuthorization(user,{force:true});}catch(e){
   // Only the signed provider's definite absence allows re-creating the SAME number. Timeout never does.
   if(e.channelCode!=='RESOURCE_NOT_EXISTS'||!['creating','unknown'].includes(claimed.a.status))throw e;
   const a=await transaction(async db=>{await assertAccountAllowed(db,user.id,'withdrawal');return (await db.query("UPDATE payout_authorizations SET status='creating',create_lease_until=now()+interval '90 seconds',create_lease_token=$2 WHERE id=$1 AND status IN ('creating','unknown') AND (create_lease_until IS NULL OR create_lease_until<now()) RETURNING *",[claimed.a.id,randomUUID()])).rows[0];});
   if(!a)fail('微信收款授权正在创建，请稍后刷新',409);return createAuthorizationAttempt(user,a);
  }
  if(state.status==='WAIT_USER_CONFIRM'&&Date.now()-new Date(claimed.a.created_at)>=86400000){await closePayoutAuthorization(user);return {enabled:true,status:'CLOSED',message:'旧授权已过期并关闭，请重新点击开通微信收款'};}
  return state;
 }
 return createAuthorizationAttempt(user,claimed.a);
}
export async function closePayoutAuthorization(user){const a=await currentPayoutAuthorization(pool,user.id);if(!a)return ownPayoutAuthorization(user);const r=await (await configuredWechatPayoutClient()).closeAuthorization(a.out_authorization_no);return {enabled:payoutConfiguration().enabled,...await applyAuthorizationResult(a,r)};}
export async function payoutAuthorizationNotification(headers,raw){
 const {configuredWechatClient}=await import('./wechatPay.js');const notification=(await configuredWechatClient()).decodeNotification(headers,raw),r=notification.data;
 if(!r?.out_authorization_no||typeof notification.id!=='string'||notification.id.length>128)fail('授权通知无效');
 const a=(await pool.query('SELECT * FROM payout_authorizations WHERE out_authorization_no=$1',[r.out_authorization_no])).rows[0];if(!a)fail('授权单不存在',404);
 // Callback is a wakeup only: a verified query prevents delayed authorize events reviving a closed authorization.
 if(a.status==='CLOSED')return view(a);
 const verified=await (await configuredWechatPayoutClient()).queryAuthorization(a.out_authorization_no);return applyAuthorizationResult(a,verified);
}
