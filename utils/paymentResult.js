module.exports=function paymentResult(value){
  if(value.ok)return '支付已确认';
  return ({pending:'正在核对付款，请稍后刷新',cancelled:'已取消微信付款，订单仍待支付',expired:'订单支付已超时',closed:'订单已关闭',changed:'订单状态已变化，请刷新'})[value.reason] || '请刷新订单核对付款状态';
};
