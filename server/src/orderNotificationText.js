// Derive wording from the authenticated recipient's role; keep event identity unchanged.
export function orderNotificationText(order,kind,role,fallback='订单进度已更新，请查看订单详情'){
 const seller=role==='seller',event=String(kind).split(':')[0];
 switch(event){
 case 'paid':return seller?'买家已付款，请及时发货；订单款项暂未结算':'付款成功，等待卖家发货';
 case 'cancelled':return seller?'订单已取消，占用库存已释放，无需发货':String(fallback).includes('超时')?'支付超时，订单已关闭；如已扣款请联系平台核查':'订单已取消；如已扣款请联系平台核查';
 case 'delivered':return seller?'你已确认发货，等待买家确认收货':'卖家已确认发货，请核对商品后确认收货；有异议可提交投诉';
 case 'completed':return seller?'交易完成，收益按冷静期规则解锁；解锁前不可购买、抵扣或提现':'交易已完成，可在订单详情查看交易记录';
 case 'refunded':return seller?'退款已完成，该订单冻结收益已解除；商品已下架，请核查后再上架':order.payment_channel==='WECHAT'?'退款已按原支付来源退回，微信部分到账时间以支付渠道为准':'退款已完成，积分已退回你的原支付来源';
 case 'refunding':case 'refund-approved-by-seller':return seller?'退款已获批准，等待原支付渠道处理；此订单不可继续发货':'退款已获批准，正在按原支付来源处理，请等待结果';
 case 'refund-requested':return seller?'买家申请未发货退款，请进入订单同意或填写拒绝理由；处理期间暂停发货和结算':'你已申请未发货退款，等待卖家处理；拒绝或处理超时后转平台审核';
 case 'dispute-open':return seller?'买家提交投诉，平台审核中；此订单暂停发货和结算':'你的投诉已提交，平台审核中；此订单已冻结';
 case 'refund-platform-review':return seller?'退款申请已转平台审核，请配合提供证据；此订单继续冻结':'退款申请已转平台审核，请按需补充证据；此订单继续冻结';
 case 'admin-delivery-verified':return seller?'平台已核实交付，订单恢复待收货，等待买家确认':'平台已核实交付，订单恢复待收货；收货确认期限已重新开始，有异议可提交投诉';
 default:return fallback;
 }
}
