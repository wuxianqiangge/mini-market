// Pure validation: shared by the HTTP service and tests, never opens a database.
const reject=message=>{throw Object.assign(new Error(message),{status:400});};
export const commissionTypes=Object.freeze({monster:'怪物悬赏',companion:'陪陪悬赏',other:'其他悬赏'});
export const commissionStates=Object.freeze({open:'悬赏中',in_progress:'进行中',completed:'已完成',cancelled:'已取消',expired:'已过期'});
export function text(value,label,max,{required=false}={}){
 if(value===undefined||value===null)value='';
 if(typeof value!=='string')reject(label+'格式无效');
 const clean=value.trim();
 if(clean.length>max||required&&!clean)reject(label+'限'+(required?'1':'0')+'至'+max+'字');
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|<\/?\w+[^>]*>|https?:\/\/|javascript:|(?:加微|加V|代开发票|色情|赌博)/i.test(clean))reject(label+'含有不支持或违规的内容，请改为游戏相关说明');
 return clean;
}
function integer(v,label,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)reject(label+'范围无效');return v;}
function amount(v){if(v===null||v===undefined||v==='')return null;return integer(v,'预算/报价金额（分）',0,100000000);}
export function validateCommission(body,maxHours=168){
 if(!body||typeof body!=='object'||Array.isArray(body)||!Object.hasOwn(commissionTypes,body.type))reject('悬赏类型无效');
 if(Object.hasOwn(body,'images')||Object.hasOwn(body,'image'))reject('悬赏不支持上传图片');
 const details=body.details||{};if(typeof details!=='object'||Array.isArray(details))reject('需求条件无效');
 const type=body.type;
 return {type,title:text(body.title,'标题',40,{required:true}),description:text(body.description,'需求描述',800,{required:true}),
  quantity:type==='monster'?integer(body.quantity??1,'数量',1,99):1,budgetMinor:amount(body.budgetMinor),hours:integer(body.hours??24,'有效小时',1,maxHours),
  details:type==='monster'?{conditions:text(details.conditions,'怪物条件',300)}:type==='companion'?{people:integer(details.people??1,'人数',1,99),timeRequirement:text(details.timeRequirement,'时间要求',150,{required:true})}:{}};
}
export function validateResponse(body){return {quoteMinor:amount(body?.quoteMinor),note:text(body?.note,'接单说明',300,{required:true})};}
export function validateCommissionSettings(body){
 if(!body||typeof body.revision!=='string'||!/^[1-9]\d{0,17}$/.test(body.revision))reject('请先读取当前设置版本');
 return {maxActive:integer(body.maxActive,'有效委托上限',0,1000),maxHours:integer(body.maxHours,'有效小时上限',1,8760),revision:body.revision};
}
export function effectiveCommission(row,now=Date.now()){
 if(row.status==='cancelled')return 'cancelled';
 if(Number(row.completed_count||0)>=row.quantity)return 'completed';
 if(row.claim_user_id)return 'in_progress';
 if(row.status==='expired'||new Date(row.expires_at).getTime()<=Number(now))return 'expired';
 return 'open';
}
