export function payoutConfiguration(env=process.env){
 const number=(key,fallback)=>{const raw=env[key]??String(fallback);if(!/^[1-9][0-9]{0,8}$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw Error('转账额度配置无效：'+key);return Number(raw);};
 const sceneId=env.WECHAT_PAYOUT_SCENE_ID||'1009';if(sceneId!=='1009')throw Error('当前仅接入已报备的采购货款场景');
 return {enabled:env.WECHAT_PAYOUT_ENABLED==='true'&&env.WECHAT_PAYOUT_SCENE_CONFIRMED==='true',sceneConfirmed:env.WECHAT_PAYOUT_SCENE_CONFIRMED==='true',sceneId,
 singleMaxMinor:number('WECHAT_PAYOUT_SINGLE_MAX_MINOR',20000),userDayMaxMinor:number('WECHAT_PAYOUT_USER_DAY_MAX_MINOR',20000),merchantDayMaxMinor:number('WECHAT_PAYOUT_MERCHANT_DAY_MAX_MINOR',500000)};
}
export function checkPayoutAmount(net,c){return !Number.isSafeInteger(net)||net<1?'到账金额无效':net<10?'微信到账金额最低0.10元，请增加申请金额':net>c.singleMaxMinor?'到账金额超过微信单笔转账额度':null;}
export function payoutActions({channel,status}){
 if(channel!=='wechat')return ({pending:['processing','rejected'],processing:['paid','unknown','failed'],unknown:['query'],failed:['pending','rejected']})[status]||[];
 return ({pending:['approve','reject'],processing:['query'],unknown:['query'],failed:['retry','reject']})[status]||[];
}
export const payoutDelay=attempt=>[5,15,30,60,300][Math.min(Math.max(attempt-1,0),4)]*1000;
// A later send can time out even when an earlier send returned NOT_ENOUGH.
// Never keep displaying the earlier rejection as the outcome of that later send.
export function payoutErrorRecovery(previousCode,errorCode,operation='query'){
 const code=previousCode==='NOT_ENOUGH'&&operation==='query'?previousCode:errorCode||'RESULT_UNKNOWN';
 return {code,manualActionRequired:code==='NOT_ENOUGH'};
}
// Re-entry is three calendar days; the separate read-only query window is thirty days.
export function canResumePayout(a,now=Date.now()){
 const created=Date.parse(a?.created_at);if(!Number.isFinite(created)||created>now)return false;
 const ageDays=Math.floor((now+28800000)/86400000)-Math.floor((created+28800000)/86400000);
 return ageDays<3&&['unknown','ACCEPTED','PROCESSING'].includes(a.status)&&(['NOT_ENOUGH','NOT_FOUND','RESOURCE_NOT_EXISTS'].includes(a.error_code)||['ACCEPTED','PROCESSING'].includes(a.status));
}
export function payoutResultMatches(r,a){return r&&r.mch_id===a.merchant_id&&r.appid===a.appid&&r.out_bill_no===a.out_bill_no&&Number.isSafeInteger(r.transfer_amount)&&r.transfer_amount===Number(a.net)&&typeof r.transfer_bill_no==='string'&&/^[A-Za-z0-9]{1,64}$/.test(r.transfer_bill_no)&&(!a.transfer_bill_no||a.transfer_bill_no===r.transfer_bill_no)&&(!r.openid||r.openid===a.openid);}
