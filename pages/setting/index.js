const market=require('../../utils/market');
const platform=require('./platformInfo');
Page(require('../../utils/homeSharing')('pages/setting/index',{
 data:{sections:[],operatorName:platform.operatorName,icpNumber:platform.icpNumber,support:'',email:platform.contact.email},
 onShow(){
  const policy=market.getWithdrawalPolicy?.(),fee=((policy?.feeBps??1500)/100)+'%';
  const contact=platform.contact.wechat;
  this.setData({support:contact&&contact!=='xxxxxxxxx'?contact:'',sections:[
   {title:'购买与收货',items:['付款方式与可用积分以订单结算页为准；平台不提供钱包充值。','付款后等待卖家交付，实际收到并核对无误后再确认收货。','退款或投诉请在订单内申请。微信付款原路退款，积分退回原来源；纠纷期间暂停该订单结算。']},
   {title:'收益与提现',items:['冷静期和风险冻结中的积分不可交易或提现。','提现手续费当前为'+fee+'，提交前会显示手续费和实际到账金额。','提现需审核，通过微信转账或管理员手工处理。到账进度请在收益中心查看。']},
   {title:'消息提醒',items:['订单通知与聊天可在消息页查看。微信提醒需主动授权，拒绝不影响交易。','一次性授权通常对应一次发送机会，不代表永久开启。卖家可在「我发布的」为商品补充提醒，实际发送以微信结果为准。']},
   {title:'隐私与账户',items:['自选昵称和头像另行确认公开，也可使用系统资料；商品内容公开展示。授权手机号加密保存，不向交易对方公开，管理员售后查询会留记录。','普通聊天满7天清理；进行中订单或未结纠纷相关聊天暂缓，结束满7天后清理。必要的订单、资金流水与投诉材料继续保留。','不要在商品或聊天中发送密码、验证码、证件等敏感资料。','资料可在「我的」修改。注销或删除数据请联系管理员；有在途订单、余额或纠纷时需先处理，必要交易记录保留。']}
  ]});
 },
 openLegal(e){wx.navigateTo({url:'/pages/legal/index?kind='+e.currentTarget.dataset.kind});},
 copyEmail(){if(this.data.email)wx.setClipboardData({data:this.data.email});},
 copySupport(){if(this.data.support)wx.setClipboardData({data:this.data.support});},
}));
