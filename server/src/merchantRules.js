import {fail} from './security.js';
export const merchantDefaults=Object.freeze({quotaEnabled:false,reviewsEnabled:false,rankingEnabled:false,initialLimit:5,upgradeSalesMinor:'10000',ratingWeight:70,speedWeight:30});
export function validateMerchantRules(input,current=merchantDefaults){
 const next={...current};
 for(const key of ['quotaEnabled','reviewsEnabled','rankingEnabled'])if(input[key]!==undefined){if(typeof input[key]!=='boolean')fail('商家开关参数无效');next[key]=input[key];}
 for(const [key,max] of [['initialLimit',1000],['ratingWeight',100],['speedWeight',100]])if(input[key]!==undefined){if(!Number.isInteger(input[key])||input[key]<0||input[key]>max)fail('商家规则范围无效');next[key]=input[key];}
 if(input.upgradeSalesMinor!==undefined){if(!/^\d{1,9}$/.test(String(input.upgradeSalesMinor))||BigInt(input.upgradeSalesMinor)>100000000n)fail('升级门槛无效');next.upgradeSalesMinor=String(BigInt(input.upgradeSalesMinor));}
 if(next.ratingWeight+next.speedWeight!==100)fail('评分和发货权重之和须为100');
 return next;
}
export function validateMerchantPermission(input){
 if(!['initial','intermediate'].includes(input.level)||input.limit!==null&&(!Number.isInteger(input.limit)||input.limit<0||input.limit>1000))fail('发布额度为0至1000，或留空沿用全局');
 if(typeof input.expectedRevision!=='string'||!/^\d{1,19}$/.test(input.expectedRevision))fail('请重新读取商户权限');
 if(typeof input.reason!=='string' || !input.reason.trim())fail('请填写修改依据');
 return {...input,reason:input.reason.trim()};
}
export async function merchantRules(db){
 const r=(await db.query('SELECT * FROM merchant_rules WHERE id=1')).rows[0];
 return {revision:String(r.revision),quotaEnabled:r.quota_enabled,reviewsEnabled:r.reviews_enabled,rankingEnabled:r.ranking_enabled,initialLimit:r.initial_limit,upgradeSalesMinor:String(r.upgrade_sales_minor),ratingWeight:r.rating_weight,speedWeight:r.speed_weight};
}
