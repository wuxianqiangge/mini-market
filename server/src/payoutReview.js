import {createHmac,timingSafeEqual} from 'node:crypto';
import {fail} from './security.js';
const terms=w=>JSON.stringify([w.id,w.user_id,String(w.payout_revision),String(w.amount),String(w.net),w.status,w.payout_channel]);
const sign=(value,secret)=>createHmac('sha256',secret).update(value).digest('base64url');
export function reviewToken(w,checkedAt,{secret=process.env.ADMIN_TOKEN,now=Date.now(),targetChannel=w.payout_channel}={}){
 if(!secret)fail('检测确认服务未配置',503);
 const value=Buffer.from(JSON.stringify({terms:terms(w),checkedAt,expires:now+60000,targetChannel})).toString('base64url');return value+'.'+sign(value,secret);
}
export function verifyReviewToken(token,w,{secret=process.env.ADMIN_TOKEN,now=Date.now(),targetChannel=w.payout_channel}={}){
 try{if(!secret||typeof token!=='string'||token.length>3000)throw Error();const [value,signature,...extra]=token.split('.'),expected=sign(value,secret);if(extra.length||typeof signature!=='string'||signature.length!==expected.length||!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))throw Error();const report=JSON.parse(Buffer.from(value,'base64url'));if(report.terms!==terms(w)||report.targetChannel!==targetChannel||!Number.isFinite(report.expires)||report.expires<=now||report.expires>now+60000)throw Error();return report;}catch{fail('检测报告已过期或提现信息有变化，请重新检测后确认',409);}
}
export async function assertPayoutReview(db,token,w,options={}){
 const proof=verifyReviewToken(token,w,options);
 if(!Number.isFinite(Date.parse(proof.checkedAt))||Date.now()-Date.parse(proof.checkedAt)>60000)fail('检测报告已过期，请重新检测',409);
 await assertPlatformPayoutReady(db);
 return proof;
}
export async function assertPlatformPayoutReady(db){
 const r=(await db.query('SELECT report,checked_at,failed,started_at,finished_at FROM accounting_check_state WHERE id=true')).rows[0];
 const age=r?.checked_at?Date.now()-new Date(r.checked_at).getTime():Infinity;
 if(!r||r.failed||r.started_at&&(!r.finished_at||r.started_at>r.finished_at)||!Number.isFinite(age)||age<0||age>60000||!r.report?.internalOk||r.report.sourceReviewRequired)fail('平台检测结果已过期、未完成或存在异常，请重新检测',409);
}
export function payoutErrorNote(code){return code==='NOT_ENOUGH'?'运营账户余额不足（NOT_ENOUGH）。不会自动重发；可切换手工转账，或充值后检测并继续原微信单。切换手工时永久停用该原微信单的本地发送，金额和冻结积分不变。':'微信转账结果待核查'+(code?'（'+code+'）':'')+'，积分继续冻结，请先查询原单，勿重复打款。';}
