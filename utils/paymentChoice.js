const market=require('./market');
module.exports=async function choosePayment(order){
 const wallet=market.getWallet(),price=order.priceMinor;
 if(market.isServer && order.paymentChannel==='WECHAT')return 'WECHAT';
 const available={CONSUMPTION:wallet.spendablePoints||0,WITHDRAWABLE:wallet.tradingPoints ?? wallet.withdrawablePoints ?? 0};
 const names={CONSUMPTION:'消费积分',WITHDRAWABLE:'可提现积分（也可用于交易）'};
 const choices=market.isServer?[{value:'WECHAT',label:`微信全额付款 ¥${(price/100).toFixed(2)}`}]:[];
 for(const key of (market.isServer?['WITHDRAWABLE']:['CONSUMPTION','WITHDRAWABLE'])){
  const offset=Math.min(price,available[key]);if(offset<=0)continue;
  if(offset===price)choices.push({value:key,label:`${names[key]}全额支付 ${price/100}分`});
  else if(market.isServer)choices.push({value:{method:'WECHAT',deduction:key,expectedOffsetMinor:offset},label:`${names[key]}抵扣 ${offset/100}分，微信付 ¥${((price-offset)/100).toFixed(2)}`});
 }
 if(choices.length===1 && choices[0].value==='WECHAT')return 'WECHAT';
 if(!choices.length){wx.showToast({title:'当前演示积分不足',icon:'none'});return null;}
 const selected=await new Promise(resolve=>wx.showActionSheet({itemList:choices.map(c=>c.label),success:r=>resolve(choices[r.tapIndex]?.value||null),fail:()=>resolve(null)}));
 if(!selected || selected==='WECHAT')return selected;
 const partial=typeof selected==='object';
 return new Promise(resolve=>wx.showModal({title:partial?'确认余额抵扣':'确认积分付款',content:partial?
  `订单金额 ¥${(price/100).toFixed(2)}，使用${names[selected.deduction]}抵扣 ${selected.expectedOffsetMinor/100}分，微信实付 ¥${((price-selected.expectedOffsetMinor)/100).toFixed(2)}。未支付时抵扣积分暂时锁定，取消后释放；退款按现金和积分各自原路退回。`:
  `使用${names[selected]}全额支付 ${price/100}分，不扣微信余额。退款退回原积分来源，收入积分保留原冷静期。`,success:r=>resolve(r.confirm?selected:null),fail:()=>resolve(null)}));
};
