const graph={PENDING_PAYMENT:['WAITING_DELIVERY','CANCELLED'],WAITING_DELIVERY:['DELIVERED','DISPUTED'],DELIVERED:['COMPLETED','DISPUTED'],DISPUTED:['REFUNDING','COMPLETED'],REFUNDING:['REFUNDED']};
module.exports=function move(order,next,actor,action,note='') {
  if (!(graph[order.status] || []).includes(next)) throw new Error('订单状态不可这样变更');
  const from=order.status;
  order.status=next;
  order.logs=[...(order.logs || []),{from_state:from,to_state:next,actor,action,note,created_at:new Date().toISOString()}];
};
