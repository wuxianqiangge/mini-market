import {transaction} from './db.js';
import {fail,requireId} from './security.js';
import {lockOrder,notifyOrder} from './orderAccess.js';
import {transition,participant} from './orderStateMachine.js';

export function refundRequestPatch(order,reason){
 if(order.status!=='WAITING_DELIVERY' || !order.paid_at)fail('只有已付款未发货订单可以申请未发货退款',409);
 if(!order.refund_eligible_at || !Number.isFinite(+new Date(order.server_now)) || !Number.isFinite(+new Date(order.refund_eligible_at)) || new Date(order.server_now)<new Date(order.refund_eligible_at))fail('尚未达到未发货退款申请时间',409);
 return {dispute_status:'open',dispute_from_status:order.status,dispute_kind:'refund',dispute_reason:reason,dispute_at:order.server_now,
  refund_stage:'pending_seller',refund_response_due_at:order.policy.refund_response_hours===0?null:new Date(+new Date(order.server_now)+(order.policy.refund_response_hours ?? 24)*3600000)};
}
export function refundDecision(order,userId,body){
 if(userId!==order.seller_id)fail('只有该订单卖家可以处理退款申请',403);
 if(!body || Object.keys(body).some(k=>!['action','reason'].includes(k)) || !['agree','reject'].includes(body.action))fail('退款处理参数无效');
 if(body.reason!==undefined && (typeof body.reason!=='string' || body.reason.length>500))fail('处理理由限500字');
 if(body.action==='reject' && !body.reason?.trim())fail('拒绝退款必须填写理由');
 if(body.action==='agree' && order.refund_stage==='approved' && order.refund_seller_decision==='agree' && ['REFUNDING','REFUNDED'].includes(order.status))return 'already';
 if(body.action==='reject' && order.refund_stage==='platform_review' && order.refund_seller_decision==='reject' && order.status==='DISPUTED')return 'already';
 if(order.status!=='DISPUTED' || order.refund_stage!=='pending_seller')fail('退款申请状态已变化，请刷新',409);
 if(order.refund_response_due_at===null && order.policy.refund_response_hours===0)return body.action;
 if(!order.refund_response_due_at || !Number.isFinite(+new Date(order.refund_response_due_at)))fail('退款处理时限异常，请联系平台审核',503);
 if(new Date(order.server_now)>=new Date(order.refund_response_due_at))return 'expired';
 return body.action;
}
export async function escalateRefund(db,order,actor,reason,decision){
 await transition(db,order,'DISPUTED',actor,decision==='timeout'?'refund-response-overdue':decision==='reject'?'seller-refund-rejected':'refund-platform-review',reason,
  {refund_stage:'platform_review',refund_seller_decision:decision,refund_seller_reason:reason});
 await notifyOrder(db,order,'refund-platform-review',decision==='reject'?'卖家拒绝退款，已转平台审核；该订单继续冻结':'退款申请已转平台审核；该订单继续冻结');
}
export async function respondRefund(user,id,body){
 requireId(id);
 return transaction(async db=>{
  const order=await lockOrder(db,id,{quota:true}),decision=refundDecision(order,user.id,body);
  if(decision==='already')return {ok:true,alreadyHandled:true};
  if(decision==='expired'){await escalateRefund(db,order,{id:'system',role:'system'},'卖家处理退款超时，自动转平台审核','timeout');return {ok:false,reason:'expired'};}
  const actor=participant(order,user.id);
  if(decision==='reject')await escalateRefund(db,order,actor,body.reason.trim(),'reject');
  else{
   await transition(db,order,'REFUNDING',actor,'seller-refund-approved','卖家同意退款，等待原支付渠道确认',
    {refund_stage:'approved',refund_seller_decision:'agree',refund_seller_reason:body.reason?.trim() || '卖家同意退款'});
   await notifyOrder(db,order,'refund-approved-by-seller','卖家已同意，退款处理中；成功后按原支付来源退回');
  }
  return {ok:true};
 });
}
