import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {fail,hash} from './security.js';
import {entry} from './money.js';
import {restore} from './settlements.js';
import {assertWalletIntegrity,integrityReport} from './integrity.js';
import {reviewToken,assertPayoutReview,assertPlatformPayoutReady,payoutErrorNote} from './payoutReview.js';
import {assertAccountAllowed} from './operations.js';
import {controls} from './controls.js';
import {lockWithdrawalContext} from './withdrawalLock.js';
import {payoutConfiguration,checkPayoutAmount,payoutDelay,payoutResultMatches,canResumePayout,payoutErrorRecovery} from './payoutPolicy.js';
import {checkPayoutSources} from './payoutSources.js';
import {currentPayoutAuthorization,syncPayoutAuthorization,payoutIdentity} from './payoutAuthorization.js';
import {configuredWechatPayoutClient} from './wechatPayoutClient.js';
const terminal=['SUCCESS','FAIL','CANCELLED','blocked'];
async function budgetLock(db){await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['market-payout-'+(payoutIdentity().merchantId||'disabled')]);}
async function today(db){return (await db.query("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS budget_date")).rows[0].budget_date;}
async function budget(db,a,release=false){
 const c=payoutConfiguration();for(const [scope,limit]of [['merchant',c.merchantDayMaxMinor],['user:'+a.user_id,c.userDayMaxMinor]]){
  await db.query('INSERT INTO payout_limit_usage(day,merchant_id,scope) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[a.budget_day,a.merchant_id,scope]);
  const r=await db.query('UPDATE payout_limit_usage SET used=used+$4 WHERE day=$1 AND merchant_id=$2 AND scope=$3 AND used+$4 BETWEEN 0 AND $5 RETURNING used',[a.budget_day,a.merchant_id,scope,release?-Number(a.net):Number(a.net),release?'9223372036854775807':String(limit)]);
  if(!r.rowCount)fail(scope==='merchant'?'微信商户今日转账额度不足':'该用户今日微信收款额度不足',409);
 }
}
async function audit(db,w,actor,action,note,from,to){await db.query('INSERT INTO admin_audit(actor,withdrawal_id,action,note,from_state,to_state,evidence) VALUES($1,$2,$3,$4,$5,$6,$4)',[actor,w.id,action,note,from,to]);}
async function insufficientHandoff(db,w){
 if(w.payout_channel!=='wechat'||w.status!=='unknown')return null;
 const a=(await db.query('SELECT * FROM payout_attempts WHERE withdrawal_id=$1 ORDER BY attempt_no DESC LIMIT 1 FOR UPDATE',[w.id])).rows[0];
 if(!a||a.send_disabled||a.status!=='unknown'||a.error_code!=='NOT_ENOUGH'||a.transfer_bill_no||a.resume_requested||a.cancel_requested||a.lease_until&&new Date(a.lease_until)>new Date())return null;
 if((await db.query("SELECT 1 FROM payout_receipts WHERE reference=$1 AND kind='transfer' LIMIT 1",[a.id])).rowCount)return null;
 return a;
}
async function disableOriginalPayout(db,a,actor){
 await db.query("UPDATE payout_attempts SET send_disabled=true,handoff_by=$2,handoff_at=clock_timestamp(),resume_requested=false,cancel_requested=false,resume_review_expires_at=NULL,lease_until=NULL,lease_token=NULL,next_query_at='infinity' WHERE id=$1",[a.id,actor]);
}
async function eligibility(db,w){
 const c=payoutConfiguration();if(!c.enabled)fail('微信自动打款尚未开启',503);if(w.payout_channel!=='wechat')fail('此笔为历史人工提现，请按原通道处理',409);
 await assertAccountAllowed(db,w.user_id,'withdrawal');if(!(await controls(db)).withdrawals_open)fail('平台已暂停提现',503);
 await assertWalletIntegrity(db,[w.user_id]);const amountReason=checkPayoutAmount(Number(w.net),c);if(amountReason)fail(amountReason,409);
 const sources=await checkPayoutSources(db,w);if(!sources.ok)fail(sources.reasons.join('；')+(sources.orderCodes.length?'（'+sources.orderCodes.join('、')+'）':''),409);
 const auth=await currentPayoutAuthorization(db,w.user_id);const u=(await db.query('SELECT openid FROM users WHERE id=$1',[w.user_id])).rows[0];
 if(!auth||auth.status!=='TAKING_EFFECT'||auth.openid!==u?.openid||!auth.checked_at||Date.now()-new Date(auth.checked_at)>30000)fail('微信收款授权未生效或需要重新核验',409);
 return {auth,sources};
}
export async function payoutPreflight(id,{resume=false,manual=false,targetChannel=null}={}){
 if(targetChannel!==null&&!['manual','wechat'].includes(targetChannel))fail('提现通道无效');
 const seed=(await pool.query('SELECT user_id,payout_channel FROM withdrawals WHERE id=$1',[id])).rows[0];if(!seed)fail('提现申请不存在',404);
 let authError='';if((targetChannel||seed.payout_channel)==='wechat'&&!manual)try{await syncPayoutAuthorization({id:seed.user_id},{force:true});}catch(e){authError=e.message;}
 const report=await integrityReport({force:true});
 return transaction(async db=>{const {withdrawal:w}=await lockWithdrawalContext(db,id),reasons=[];
  const platformOk=report.internalOk===true&&!report.sourceReviewRequired;if(!platformOk)reasons.push(report.internalOk?'平台存在待核查的非微信积分来源':'平台积分对账存在异常');
  let accountOk=true;try{await assertWalletIntegrity(db,[w.user_id]);}catch(e){accountOk=false;reasons.push(e.message);}
  if(resume){const a=(await db.query('SELECT status,error_code,created_at FROM payout_attempts WHERE withdrawal_id=$1 ORDER BY attempt_no DESC LIMIT 1',[id])).rows[0];if(!a||!['processing','unknown'].includes(w.status)||!canResumePayout(a))reasons.push('当前原单不满足续付条件或已超过重试期，请查询进度并核查原单');}
  else if(!['pending','failed'].includes(w.status)&&!(targetChannel==='manual'&&await insufficientHandoff(db,w)))reasons.push('当前状态不能开始打款，请刷新或查询原单');
  try{if(targetChannel){await assertChannelSwitch(db,w,targetChannel);if(targetChannel==='wechat'){if(authError)fail(authError,409);await eligibility(db,{...w,payout_channel:'wechat'});}}
   else if(manual)await assertManualFallback(db,w);else if(w.payout_channel==='wechat'){if(authError)fail(authError,409);await eligibility(db,w);}else{await assertAccountAllowed(db,w.user_id,'withdrawal');if(!(await controls(db)).withdrawals_open)fail('平台已暂停提现',503);}}catch(e){if(!reasons.includes(e.message))reasons.push(e.message);}
  const eligible=reasons.length===0;return {eligible,reasons,revision:String(w.payout_revision),checkedAt:report.checkedAt,platform:{ok:platformOk,difference:report.platform?.difference,accountIssues:report.accountIssueCount,businessIssues:report.businessIssueCount},account:{ok:accountOk},amountMinor:String(w.amount),feeMinor:String(w.fee),netMinor:String(w.net),channel:targetChannel||(manual?'manual':w.payout_channel),switching:!!targetChannel,...(eligible?{reviewToken:reviewToken(w,report.checkedAt,{targetChannel:targetChannel||w.payout_channel})}:{})};
 });
}
export async function approvePayout(id,body,actor){
 if(!payoutConfiguration().enabled)fail('微信自动打款尚未开启',503);
 const seed=(await pool.query('SELECT user_id FROM withdrawals WHERE id=$1',[id])).rows[0];if(!seed)fail('提现申请不存在',404);
 await syncPayoutAuthorization({id:seed.user_id},{force:true});
 return transaction(async db=>{
  await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,id);
  if(w.payout_channel!=='wechat')fail('不能对人工提现调用自动打款',409);
  if((await db.query('SELECT 1 FROM payout_attempts WHERE withdrawal_id=$1 AND send_disabled LIMIT 1',[id])).rowCount)fail('该提现已切换手工，原微信单已永久停发',409);
  const old=(await db.query('SELECT * FROM payout_attempts WHERE withdrawal_id=$1 ORDER BY attempt_no DESC LIMIT 1',[id])).rows[0];
  if(w.status==='paid'||w.status==='processing'||w.status==='unknown')return {ok:true,status:w.status,alreadyApplied:true};
  if(!['pending','failed'].includes(w.status)||String(w.payout_revision)!==String(body.revision))fail('提现状态已变化，请刷新',409);
  if(old&&!['FAIL','CANCELLED','blocked'].includes(old.status))fail('原转账尚未确认失败，禁止重新付款',409);
  const confirmedReview=await assertPayoutReview(db,body.reviewToken,w);
  const {auth,sources}=await eligibility(db,w),day=await today(db),attemptId=randomUUID();
  await budget(db,{budget_day:day,merchant_id:auth.merchant_id,user_id:w.user_id,net:w.net});
  await db.query(`INSERT INTO payout_attempts(id,withdrawal_id,attempt_no,authorization_id,user_id,merchant_id,appid,openid,out_bill_no,scene_id,net,product_summary,budget_day,approved_by,review_expires_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,[attemptId,id,(old?.attempt_no||0)+1,auth.id,w.user_id,auth.merchant_id,auth.appid,auth.openid,'P'+attemptId.replaceAll('-','').slice(0,31),auth.scene_id,w.net,sources.productSummary,day,actor,new Date(Math.min(confirmedReview.expires,Date.parse(confirmedReview.checkedAt)+60000))]);
  if(w.status==='failed')await db.query("UPDATE withdrawals SET status='pending' WHERE id=$1",[id]);
  await db.query("UPDATE withdrawals SET status='processing',payout_revision=payout_revision+1,note='审核通过，等待微信转账' WHERE id=$1",[id]);
  await audit(db,w,actor,'wechat-approve','审核通过并提交微信转账',w.status,'processing');return {ok:true,status:'processing'};
 });
}
export const retryFailedPayout=approvePayout;
async function assertManualFallback(db,w){
 if(w.payout_channel!=='wechat'||!['pending','failed'].includes(w.status))fail('原微信转账结果未确认，不能改为手工打款',409);
 const unsafe=await db.query("SELECT 1 FROM payout_attempts a WHERE withdrawal_id=$1 AND (status NOT IN ('FAIL','CANCELLED','blocked') OR status IN ('FAIL','CANCELLED') AND NOT EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=a.id AND r.kind='transfer' AND r.state=a.status)) LIMIT 1",[w.id]);if(unsafe.rowCount)fail('原微信单尚未确认失败或取消，禁止手工补打',409);
 await assertAccountAllowed(db,w.user_id,'withdrawal');await assertWalletIntegrity(db,[w.user_id]);if(!(await controls(db)).withdrawals_open)fail('平台已暂停提现',503);const sources=await checkPayoutSources(db,w);if(!sources.ok)fail(sources.reasons.join('；'),409);
}
export async function manualPayoutFallback(id,body,actor){return transaction(async db=>{
 await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,id);await assertPayoutReview(db,body.reviewToken,w);await assertManualFallback(db,w);
 if(w.status==='failed')await db.query("UPDATE withdrawals SET status='pending' WHERE id=$1",[id]);
 await db.query("UPDATE withdrawals SET payout_channel='manual',status='processing',note='原微信单已排除重复支付风险，检测通过后改为手工处理',payout_revision=payout_revision+1 WHERE id=$1",[id]);await audit(db,w,actor,'wechat-to-manual','检测通过后切换手工打款；尚未登记到账',w.status,'processing');return {ok:true,status:'processing',manual:true};
});}
async function assertChannelSwitch(db,w,targetChannel){
 const handoff=targetChannel==='manual'?await insufficientHandoff(db,w):null;
 if(!['manual','wechat'].includes(targetChannel)||targetChannel===w.payout_channel||!['pending','failed'].includes(w.status)&&!handoff)fail('当前状态不能切换付款方式，请等待正在执行的请求结束',409);
 if(targetChannel==='wechat'&&(await db.query('SELECT 1 FROM payout_attempts WHERE withdrawal_id=$1 AND send_disabled LIMIT 1',[w.id])).rowCount)fail('该提现已转手工，原微信单永久停发；请继续手工处理',409);
 const unsafe=await db.query("SELECT 1 FROM payout_attempts a WHERE withdrawal_id=$1 AND id IS DISTINCT FROM $2::uuid AND (status NOT IN ('FAIL','CANCELLED','blocked') OR status IN ('FAIL','CANCELLED') AND NOT EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=a.id AND r.kind='transfer' AND r.state=a.status)) LIMIT 1",[w.id,handoff?.id||null]);
 if(unsafe.rowCount)fail('原微信单尚未确认失败或撤销，不能切换付款方式',409);
 await assertAccountAllowed(db,w.user_id,'withdrawal');await assertWalletIntegrity(db,[w.user_id]);if(!(await controls(db)).withdrawals_open)fail('平台已暂停提现',503);
 const sources=await checkPayoutSources(db,w);if(!sources.ok)fail(sources.reasons.join('；'),409);
 return handoff;
}
export async function switchPayoutChannel(id,body,actor){
 if(!['manual','wechat'].includes(body.targetChannel))fail('提现通道无效');
 if(body.targetChannel==='wechat'){const seed=(await pool.query('SELECT user_id FROM withdrawals WHERE id=$1',[id])).rows[0];if(!seed)fail('提现申请不存在',404);await syncPayoutAuthorization({id:seed.user_id},{force:true});}
 return transaction(async db=>{await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,id);
  if(String(body.revision)!==String(w.payout_revision))fail('提现信息已变化，请刷新后重新检测',409);
  await assertPayoutReview(db,body.reviewToken,w,{targetChannel:body.targetChannel});const handoff=await assertChannelSwitch(db,w,body.targetChannel);
  if(handoff){await disableOriginalPayout(db,handoff,actor);await audit(db,w,actor,'wechat-insufficient-handoff','余额不足后由管理员切换手工；原微信单 '+handoff.out_bill_no+' 永久停止本地发送，不伪造微信终态，金额和冻结积分不变',w.status,'pending');}
  if(body.targetChannel==='wechat')await eligibility(db,{...w,payout_channel:'wechat'});
  await db.query("UPDATE withdrawals SET payout_channel=$2,status='pending',note=$3,payout_revision=payout_revision+1 WHERE id=$1",[id,body.targetChannel,body.targetChannel==='manual'?'已切换手工转账，尚未打款；请核验后开始处理':'已切换微信转账，尚未打款；请重新检测并审核']);
  await audit(db,w,actor,'payout-channel-changed',w.payout_channel+' → '+body.targetChannel+'；金额、手续费和冻结积分不变',w.status,'pending');return {ok:true,status:'pending',channel:body.targetChannel};
 });
}
export async function cancelPayout(id,body,actor){return transaction(async db=>{
 await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,id);
 if(w.payout_channel!=='wechat'||!['processing','unknown'].includes(w.status)||String(body.revision)!==String(w.payout_revision))fail('提现状态已变化，请刷新后核查原单',409);
 const a=(await db.query('SELECT * FROM payout_attempts WHERE withdrawal_id=$1 ORDER BY attempt_no DESC LIMIT 1 FOR UPDATE',[id])).rows[0];
 if(!a||terminal.includes(a.status))fail('原微信单已结束或不存在，请刷新查看结果',409);
 if(a.status!=='queued')fail('授权后转账不支持撤销；只能取消尚未发送的本地排队，请查询或核实原单',409);
 const identity=payoutIdentity();if(a.appid!==identity.appId||a.merchant_id!==identity.merchantId)fail('原单商户或应用与当前配置不一致，请恢复配置后核查',409);
 if(a.cancel_requested)return {ok:true,cancelling:true,alreadyApplied:true};
 await db.query('UPDATE payout_attempts SET cancel_requested=true,resume_requested=false,resume_review_expires_at=NULL,next_query_at=now() WHERE id=$1',[a.id]);
 await db.query("UPDATE withdrawals SET note='已安排取消尚未发送的本地排队；处理完成前积分保持冻结',payout_revision=payout_revision+1 WHERE id=$1",[id]);
 await audit(db,w,actor,'wechat-cancel-requested','取消尚未发送的本地排队；不调用微信撤销，不释放积分',w.status,w.status);return {ok:true,cancelling:true};
});}
export async function resumePayout(id,body,actor){
 const a=(await pool.query('SELECT * FROM payout_attempts WHERE withdrawal_id=$1 ORDER BY attempt_no DESC LIMIT 1',[id])).rows[0];if(!a)fail('尚未发起微信转账',409);
 if(a.send_disabled)fail('该提现已转手工，原微信单已永久停发',409);
 const identity=payoutIdentity();if(a.merchant_id!==identity.merchantId||a.appid!==identity.appId)fail('原单商户或应用与当前配置不同，禁止续付',409);
 if(!canResumePayout(a))fail('当前原单不满足续付条件或已超过重试期，请核查原单',409);
 // Query first. A same-number replay is safe even after NOT_FOUND; never invent another bill number.
 try{const r=await (await configuredWechatPayoutClient()).queryTransfer(a.out_bill_no);if(!payoutResultMatches(r,a))fail('微信原单信息不匹配，禁止续付',503);if(['SUCCESS','FAIL','CANCELLED'].includes(r.state)){await applyPayoutResult(a.id,r);return {ok:true,status:r.state,originalResolved:true};}if(!['ACCEPTED','PROCESSING'].includes(r.state))fail('原单正在转账，请等待结果',409);}
 catch(e){if(!['NOT_FOUND','RESOURCE_NOT_EXISTS'].includes(e.channelCode))throw e;}
 await syncPayoutAuthorization({id:a.user_id},{force:true});
 return transaction(async db=>{await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,id),current=(await db.query('SELECT *,budget_day::text budget_day FROM payout_attempts WHERE id=$1 FOR UPDATE',[a.id])).rows[0];
  if(current.send_disabled||!['processing','unknown'].includes(w.status)||!['unknown','ACCEPTED','PROCESSING'].includes(current.status)||current.resume_requested||current.cancel_requested||current.lease_until&&new Date(current.lease_until)>new Date())fail('原单状态已变化或正在查询/撤销，请刷新',409);
  if(!canResumePayout(current))fail('原单不满足安全续付条件或已超过重试期，请联系管理员核查',409);
  const proof=await assertPayoutReview(db,body.reviewToken,w),{auth}=await eligibility(db,w);if(auth.id!==current.authorization_id)fail('原单收款授权已变化，不能续付',409);
  const day=await today(db);
  // Keep the original reservation; a cross-day replay also consumes today's local caps.
  if(current.budget_day!==day&&!(await db.query('SELECT 1 FROM payout_resume_budget WHERE attempt_id=$1 AND day=$2 AND NOT released',[a.id,day])).rowCount){await budget(db,{...current,budget_day:day});await db.query('INSERT INTO payout_resume_budget(attempt_id,day) VALUES($1,$2)',[a.id,day]);}
  await db.query('UPDATE payout_attempts SET resume_requested=true,resume_review_expires_at=$2,next_query_at=now() WHERE id=$1',[a.id,new Date(Math.min(proof.expires,Date.parse(proof.checkedAt)+60000))]);
  await db.query("UPDATE withdrawals SET note='已安排继续原微信单；保持原收款人和金额，不会新建转账单',payout_revision=payout_revision+1 WHERE id=$1",[id]);await audit(db,w,actor,'wechat-resume','检测通过，确认充值后继续原单',w.status,w.status);return {ok:true,status:w.status,resuming:true};
 });
}
export async function rejectPayout(id,body,actor){
 if(typeof body.reason!=='string'||!body.reason.trim())fail('请填写退回原因');
 return transaction(async db=>{await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,id);
  if(w.payout_channel!=='wechat'||String(body.revision)!==String(w.payout_revision))fail('此状态不能退回，请先查明转账结果',409);
  const handoff=await insufficientHandoff(db,w);
  if(!['pending','failed'].includes(w.status)&&!handoff)fail('此状态不能退回：正在执行请求或结果待核查，请稍后刷新',409);
  const pending=await db.query("SELECT 1 FROM payout_attempts WHERE withdrawal_id=$1 AND id IS DISTINCT FROM $2::uuid AND status NOT IN ('FAIL','CANCELLED','blocked') LIMIT 1",[id,handoff?.id||null]);if(pending.rowCount)fail('转账结果尚未确认失败，不能退回',409);
  await assertWalletIntegrity(db,[w.user_id]);
  if(handoff){await disableOriginalPayout(db,handoff,actor);await audit(db,w,actor,'wechat-insufficient-reject','余额不足后拒绝提现；永久停用原微信单 '+handoff.out_bill_no+' 的本地发送，申请积分（含手续费）全额退回。原因：'+body.reason.trim(),w.status,'rejected');}
  await restore(db,w.user_id,id,'withdrawal',Number(w.amount));await entry(db,w.user_id,'withdrawal-rejected',id,[0,0,-Number(w.amount),Number(w.amount)]);
  await db.query("UPDATE withdrawals SET status='rejected',note=$2,settled_at=now(),payout_revision=payout_revision+1 WHERE id=$1",[id,body.reason.trim()]);await audit(db,w,actor,'wechat-reject',body.reason.trim(),w.status,'rejected');return {ok:true};
 });
}
export async function claimPayout(){return transaction(async db=>{
 const a=(await db.query("SELECT * FROM payout_attempts WHERE NOT send_disabled AND status NOT IN ('SUCCESS','FAIL','CANCELLED','blocked') AND next_query_at<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY next_query_at,id LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];if(!a)return null;
 const token=randomUUID();await db.query("UPDATE payout_attempts SET lease_until=now()+interval '90 seconds',lease_token=$2,query_count=query_count+1 WHERE id=$1",[a.id,token]);return {...a,lease_token:token,query_count:a.query_count+1};
});}
export async function preparePayout(a){
 if((await pool.query('SELECT send_disabled FROM payout_attempts WHERE id=$1',[a.id])).rows[0]?.send_disabled)return null;
 if(a.cancel_requested){return transaction(async db=>{await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,a.withdrawal_id);const c=(await db.query('SELECT * FROM payout_attempts WHERE id=$1 FOR UPDATE',[a.id])).rows[0];
  if(terminal.includes(c.status)||c.lease_token!==a.lease_token||!c.cancel_requested)return null;
  await db.query('UPDATE payout_attempts SET cancel_requested=false,resume_requested=false,resume_review_expires_at=NULL WHERE id=$1',[c.id]);
  if(c.status==='queued'){if(!c.budget_released)await budget(db,c,true);await db.query("UPDATE payout_attempts SET status='blocked',budget_released=true,lease_until=NULL,lease_token=NULL,error_code='ADMIN_CANCELLED_BEFORE_SEND' WHERE id=$1",[c.id]);await db.query("UPDATE withdrawals SET status='failed',note='微信转账尚未发送，已取消排队；可切换手工或重新审核',payout_revision=payout_revision+1 WHERE id=$1",[w.id]);return null;}
  // Drain legacy cancellation requests without calling an unsupported provider API.
  await db.query("UPDATE payout_attempts SET lease_until=NULL,lease_token=NULL,next_query_at=CASE WHEN error_code='NOT_ENOUGH' THEN 'infinity'::timestamptz ELSE now() END WHERE id=$1",[c.id]);
  await db.query("UPDATE withdrawals SET note=$2,payout_revision=payout_revision+1 WHERE id=$1",[w.id,c.error_code==='NOT_ENOUGH'?payoutErrorNote('NOT_ENOUGH'):'当前授权后转账模式不支持撤销，已停止撤销请求；请查询或核实原单，积分保持冻结。']);return null;
 });}
 if(a.status!=='queued'&&Date.now()-new Date(a.created_at)>=30*86400000){
  await transaction(async db=>{const {withdrawal:w}=await lockWithdrawalContext(db,a.withdrawal_id);const current=(await db.query('SELECT * FROM payout_attempts WHERE id=$1 FOR UPDATE',[a.id])).rows[0];if(terminal.includes(current.status)||current.lease_token!==a.lease_token)return;
   await db.query("UPDATE payout_attempts SET next_query_at=now()+interval '100 years',lease_until=NULL,lease_token=NULL,error_code='QUERY_WINDOW_EXPIRED' WHERE id=$1",[a.id]);
   await db.query("UPDATE withdrawals SET note='转账已超过微信查单窗口，积分保持冻结；请联系微信核实原单，禁止再次打款',payout_revision=payout_revision+1 WHERE id=$1",[w.id]);
  });return null;
 }
 if(a.status!=='queued'&&!a.resume_requested)return a;
 if(a.resume_requested){let reason='';try{await syncPayoutAuthorization({id:a.user_id},{force:true});}catch(e){reason=e.message;}
  return transaction(async db=>{const {withdrawal:w}=await lockWithdrawalContext(db,a.withdrawal_id),c=(await db.query('SELECT *,budget_day::text budget_day FROM payout_attempts WHERE id=$1 FOR UPDATE',[a.id])).rows[0];if(terminal.includes(c.status)||c.lease_token!==a.lease_token||!c.resume_requested)return null;
   const day=await today(db);if(!canResumePayout(c))reason='原单已超过重试期，请核查原单';else if(c.budget_day!==day&&!(await db.query('SELECT 1 FROM payout_resume_budget WHERE attempt_id=$1 AND day=$2 AND NOT released',[c.id,day])).rowCount)reason='续付排队已跨日，请重新检测并审核今日额度';
   let authorizationNo;try{if(reason)fail(reason,409);await assertPlatformPayoutReady(db);const {auth}=await eligibility(db,w);if(auth.id!==c.authorization_id)fail('原单授权已变化',409);authorizationNo=auth.out_authorization_no;if(!c.resume_review_expires_at||Date.now()>=new Date(c.resume_review_expires_at))fail('续付检测报告已过期，请重新检测',409);}catch(e){reason=e.message;}
   if(reason){await db.query('UPDATE payout_attempts SET resume_requested=false,lease_until=NULL,lease_token=NULL,next_query_at=now() WHERE id=$1',[c.id]);await db.query('UPDATE withdrawals SET note=$2,payout_revision=payout_revision+1 WHERE id=$1',[w.id,'原单续付未发送：'+reason+'；积分保持冻结，请继续查原单']);return null;}
   const marked=await db.query(`UPDATE payout_attempts SET resume_requested=false,status='submitting',updated_at=now() WHERE id=$1 AND resume_review_expires_at>clock_timestamp()
    AND ((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date-(created_at AT TIME ZONE 'Asia/Shanghai')::date) BETWEEN 0 AND 2
    AND (budget_day=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date OR EXISTS(SELECT 1 FROM payout_resume_budget b WHERE b.attempt_id=payout_attempts.id AND b.day=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AND NOT b.released)) RETURNING id`,[c.id]);if(!marked.rowCount){await db.query('UPDATE payout_attempts SET resume_requested=false,lease_until=NULL,lease_token=NULL,next_query_at=now() WHERE id=$1',[c.id]);await db.query("UPDATE withdrawals SET note='原单续付未发送：检测报告过期、已跨日或已超过重试期，请重新核查原单',payout_revision=payout_revision+1 WHERE id=$1",[w.id]);return null;}
   return {...c,net:Number(c.net),authorization_no:authorizationNo,resendOriginal:true};
  });
 }
 let authorizationError='';try{await syncPayoutAuthorization({id:a.user_id},{force:true});}catch{authorizationError='收款授权查询失败，请重新审核';}
 return transaction(async db=>{await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,a.withdrawal_id);
  const current=(await db.query('SELECT *,budget_day::text budget_day FROM payout_attempts WHERE id=$1 FOR UPDATE',[a.id])).rows[0];if(current.status!=='queued'||current.lease_token!==a.lease_token)return null;
  let reason=authorizationError,preparedAuthorizationNo;try{if(current.cancel_requested)fail('管理员已取消尚未发送的微信转账，可切换通道',409);if(reason)throw Error(reason);if(current.budget_day!==await today(db))fail('未发送的转账已跨日，请重新审核',409);if(!current.review_expires_at||Date.now()>=new Date(current.review_expires_at).getTime()||Date.now()-new Date(current.created_at)>60000)fail('检测报告过期或打款排队超时，请重新检测并审核',409);await assertPlatformPayoutReady(db);const {auth}=await eligibility(db,w);if(auth.id!==current.authorization_id||auth.openid!==current.openid||auth.appid!==current.appid||auth.merchant_id!==current.merchant_id||auth.scene_id!==current.scene_id)fail('审批时的收款授权已变化，请重新审核',409);preparedAuthorizationNo=auth.out_authorization_no;const marked=await db.query("UPDATE payout_attempts SET status='submitting',updated_at=now() WHERE id=$1 AND review_expires_at>clock_timestamp() RETURNING id",[a.id]);if(!marked.rowCount)fail('检测报告已过期，请重新检测并审核',409);}catch(e){reason=e.message;}
  if(reason){await budget(db,current,true);await db.query("UPDATE payout_attempts SET status='blocked',budget_released=true,error_code=$2,lease_until=NULL,lease_token=NULL WHERE id=$1",[a.id,reason]);await db.query("UPDATE withdrawals SET status='failed',note=$2,payout_revision=payout_revision+1 WHERE id=$1",[w.id,reason]);return null;}
  return {...current,status:'submitting',net:Number(current.net),authorization_no:preparedAuthorizationNo};
 });
}
export async function recordPayoutError(a,error){
 await transaction(async db=>{const {withdrawal:w}=await lockWithdrawalContext(db,a.withdrawal_id);
 const current=(await db.query('SELECT * FROM payout_attempts WHERE id=$1 FOR UPDATE',[a.id])).rows[0];if(current.send_disabled||terminal.includes(current.status)||current.lease_token!==a.lease_token)return;
 const recovery=payoutErrorRecovery(current.error_code,error.channelCode,a.operation);
 await db.query("UPDATE payout_attempts SET status='unknown',error_code=$2,resume_requested=false,resume_review_expires_at=NULL,lease_until=NULL,lease_token=NULL,next_query_at=CASE WHEN $4 THEN 'infinity'::timestamptz ELSE now()+$3*interval '1 millisecond' END,updated_at=now() WHERE id=$1",[a.id,recovery.code,current.query_count>=20?3600000:payoutDelay(current.query_count),recovery.manualActionRequired]);
 if(['processing','unknown'].includes(w.status))await db.query("UPDATE withdrawals SET status='unknown',note=$2,payout_revision=payout_revision+1 WHERE id=$1",[w.id,payoutErrorNote(recovery.code)]);
 });
}
export async function applyPayoutResult(attemptId,r,{source='query',cancelError=''}={}){
 const seed=(await pool.query('SELECT withdrawal_id FROM payout_attempts WHERE id=$1',[attemptId])).rows[0];if(!seed)fail('转账单不存在',404);
 return transaction(async db=>{await budgetLock(db);const {withdrawal:w}=await lockWithdrawalContext(db,seed.withdrawal_id);const a=(await db.query('SELECT * FROM payout_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];
  if(!payoutResultMatches(r,a)||!['SUCCESS','FAIL','CANCELLED','CANCELING','ACCEPTED','PROCESSING','TRANSFERING'].includes(r.state))fail('微信转账结果与提现单不一致',503);
  if(terminal.includes(a.status)){if(r.state!==a.status)fail('微信转账终态冲突，请人工核查',409);return {ok:true,alreadyApplied:true};}
  const digest=hash(JSON.stringify(r));await db.query("INSERT INTO payout_receipts(id,kind,reference,payload_hash,state) VALUES($1,'transfer',$2,$3,$4) ON CONFLICT DO NOTHING",['pay-'+a.out_bill_no+'-'+digest,a.id,digest,r.state]);
  if(a.send_disabled){
   if(r.state==='SUCCESS'){await db.query("UPDATE withdrawals SET note='原微信单在切换手工后返回到账结果，请核查是否已手工付款；已阻止继续处理，禁止重复打款',payout_revision=payout_revision+1 WHERE id=$1",[w.id]);await audit(db,w,'wechat-channel','wechat-handoff-conflict','已停发原微信单返回到账；仅保留回执并提示核查，不再次扣积分',w.status,w.status);}
   return {ok:true,status:r.state,handedOff:true,conflict:r.state==='SUCCESS'};
  }
  if(r.state==='SUCCESS'){
   if(!['processing','unknown'].includes(w.status))fail('提现状态与微信到账不一致，请核查',409);
   await assertWalletIntegrity(db,[w.user_id]);await entry(db,w.user_id,'withdrawal-paid',w.id,[0,0,-Number(w.amount),0]);
   await db.query("UPDATE withdrawals SET status='paid',payout_reference=$2,settled_at=now(),note='微信转账已到账',payout_revision=payout_revision+1 WHERE id=$1",[w.id,r.transfer_bill_no]);await audit(db,w,'wechat-channel','wechat-paid',source+'核验微信到账',w.status,'paid');
  }else if(['FAIL','CANCELLED'].includes(r.state)){
   if(!a.budget_released)await budget(db,a,true);
   for(const reservation of (await db.query('SELECT day::text AS budget_date FROM payout_resume_budget WHERE attempt_id=$1 AND NOT released FOR UPDATE',[a.id])).rows){await budget(db,{...a,budget_day:reservation.budget_date},true);}
   await db.query('UPDATE payout_resume_budget SET released=true WHERE attempt_id=$1 AND NOT released',[a.id]);
   if(['processing','unknown'].includes(w.status))await db.query("UPDATE withdrawals SET status='failed',note=$2,payout_revision=payout_revision+1 WHERE id=$1",[w.id,'微信已确认失败：'+(['NOT_ENOUGH','BUDGET_NOT_ENOUGH'].includes(r.fail_reason)?'运营账户余额不足，可切换手工转账或充值后重新审核':r.fail_reason||r.state)]);
  }else{
   await db.query("UPDATE withdrawals SET status=CASE WHEN status='unknown' THEN 'unknown' ELSE 'processing' END,note=$2,payout_revision=payout_revision+1 WHERE id=$1",[w.id,r.state==='CANCELING'?'微信撤销处理中，尚未确认取消；积分继续冻结，完成后可切换手工。':source==='cancel'?'原微信单尚未确认撤销'+(cancelError?'（'+cancelError+'）':'')+'；请继续查询原单，未确认终态前不能手工补款。':r.state==='PROCESSING'?'微信正在锁定转账资金。如长时间未完成，请核对运营账户并充值；当前结果未定，请勿手工补打。':'微信已受理转账，等待结果；请勿重复打款。']);
  }
  await db.query("UPDATE payout_attempts SET status=$2,transfer_bill_no=$3,error_code=$4,budget_released=budget_released OR $5,lease_until=NULL,lease_token=NULL,next_query_at=now()+$6*interval '1 millisecond',updated_at=now() WHERE id=$1",[a.id,r.state,r.transfer_bill_no,r.fail_reason||'',r.state==='FAIL'||r.state==='CANCELLED',a.query_count>=20?3600000:payoutDelay(a.query_count)]);
  return {ok:true,status:r.state};
 });
}
export async function queryPayout(id){const a=(await pool.query('SELECT * FROM payout_attempts WHERE withdrawal_id=$1 ORDER BY attempt_no DESC LIMIT 1',[id])).rows[0];if(!a)fail('此提现尚未发起微信转账',409);if(a.send_disabled)return {status:a.status,handedOff:true,queued:false};if(terminal.includes(a.status))return {status:a.status};await pool.query('UPDATE payout_attempts SET next_query_at=least(next_query_at,now()) WHERE id=$1 AND NOT send_disabled',[a.id]);return {status:a.status,queued:true};}
