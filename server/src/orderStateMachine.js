import { fail } from './security.js';
export const STATES=Object.freeze({PENDING_PAYMENT:'PENDING_PAYMENT',WAITING_DELIVERY:'WAITING_DELIVERY',DELIVERED:'DELIVERED',COMPLETED:'COMPLETED',DISPUTED:'DISPUTED',CANCELLED:'CANCELLED',REFUNDING:'REFUNDING',REFUNDED:'REFUNDED'});
export const ACTIVE_STATES=['PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'];
const allowed={
  PENDING_PAYMENT:{WAITING_DELIVERY:['buyer'],CANCELLED:['buyer','system']},
  WAITING_DELIVERY:{DELIVERED:['seller'],DISPUTED:['buyer','admin']},
  DELIVERED:{COMPLETED:['buyer','system'],DISPUTED:['buyer','admin']},
  COMPLETED:{DISPUTED:['admin']},
  DISPUTED:{DISPUTED:['seller','system','admin'],REFUNDING:['admin','seller'],COMPLETED:['admin'],DELIVERED:['admin']},
  REFUNDING:{REFUNDED:['system','admin']},
};
export function participant(order,userId) {
  if(order.buyer_id===userId) return {id:userId,role:'buyer'};
  if(order.seller_id===userId) return {id:userId,role:'seller'};
  fail('无权处理此订单',403);
}
export async function transition(db,order,next,actor,action,note='',patch={}) {
  if(!allowed[order.status]?.[next]?.includes(actor.role)) fail('订单状态不允许此操作',409);
  if(actor.role==='buyer' && actor.id!==order.buyer_id || actor.role==='seller' && actor.id!==order.seller_id) fail('订单操作身份无效',403);
  if(next==='COMPLETED' && order.status==='DISPUTED' && order.dispute_from_status!=='DELIVERED') fail('未交付订单不能裁定结算',409);
  if(actor.role==='seller' && next==='REFUNDING' && (order.refund_stage!=='pending_seller' || patch.refund_stage!=='approved' || patch.refund_seller_decision!=='agree'))fail('卖家只能同意当前待处理的退款申请',409);
  await db.query("SELECT set_config('market.order_actor',$1,true),set_config('market.order_role',$2,true),set_config('market.order_action',$3,true),set_config('market.order_note',$4,true)",[actor.id,actor.role,action,note]);
  // This is the only application statement that changes the primary order state.
  // Database triggers enforce the graph and append old/new states in this transaction.
  const fields=new Set(['payment_spendable','payment_withdrawable','payment_choice','paid_at','ship_due_at','refund_eligible_at','tracking','shipped_at','receipt_due_at','completed_at','cancelled_at','refunded_at','dispute_status','dispute_from_status','dispute_kind','dispute_reason','dispute_at','dispute_revision','refund_stage','refund_response_due_at','refund_seller_decision','refund_seller_reason']);
  const entries=Object.entries(patch);
  if(entries.some(([key])=>!fields.has(key))) throw new Error('Unexpected transition field');
  const updates=entries.map(([key],index)=>`,${key}=$${index+4}`).join('');
  const result=await db.query(`UPDATE orders SET status=$2${updates} WHERE id=$1 AND status=$3 RETURNING status`,[order.id,next,order.status,...entries.map(([,value])=>value)]);
  if(!result.rowCount) fail('订单状态已变化，请刷新',409);
  Object.assign(order,patch,{status:next});
}
