function subscribeMerchant(market,wx,kind,referenceId,isCurrent=()=>true){
 const userId=market.getProfile?.()?.userId,config=market.getMerchantSubscriptionConfig?.(),templateId=config?.templates?.[kind];
 if(!userId||!config?.enabled||!templateId||typeof wx.requestSubscribeMessage!=='function')return Promise.resolve({accepted:false,unavailable:true});
 // Must stay synchronous until the native prompt to preserve the user's tap gesture.
 const grantKey=kind==='order'&&referenceId?market.requestKey?.():undefined;
 return new Promise((resolve,reject)=>wx.requestSubscribeMessage({tmplIds:[templateId],success:async result=>{
  if(!isCurrent()||userId!==market.getProfile?.()?.userId||result[templateId]!=='accept')return resolve({accepted:false});
  try{await market.saveMerchantSubscription({kind,referenceId,templateId,...(grantKey?{grantKey}:{})},userId);resolve({accepted:isCurrent()&&userId===market.getProfile?.()?.userId});}catch(error){reject(error);}
 },fail:()=>reject(Error('未能开启微信提醒，可稍后重试，不影响交易'))}));
}
const offers=new WeakMap();
function finishMerchantOffer(page,result){const offer=offers.get(page);if(!offer)return;offers.delete(page);page.setData({merchantReminderPrompt:false,merchantReminderBusy:false});offer.resolve(result);}
function offerMerchantSubscription(page,market,wx,kind,referenceId,count=1,options={}){
 const config=market.getMerchantSubscriptionConfig?.(),userId=market.getProfile?.()?.userId;
 if(!market.isServer||!config?.enabled||!config.templates?.[kind]||!userId||typeof wx.requestSubscribeMessage!=='function')return Promise.resolve({skipped:true});
 if(offers.has(page))return Promise.resolve({skipped:true});
 const total=Math.max(1,Math.min(99,Number.isSafeInteger(count)?count:1));
 return new Promise(resolve=>{offers.set(page,{market,wx,kind,referenceId,userId,total,remaining:total,accepted:0,busy:false,resolve});page.setData({merchantReminderPrompt:true,merchantReminderBusy:false,merchantReminderRemaining:total,merchantReminderAccepted:0,merchantReminderTitle:kind==='order'?(options.replenish?'补充新订单提醒':'发布成功，开启新订单提醒'):'申请成功，开启到账提醒',merchantReminderDescription:kind==='order'?(options.replenish?'按当前库存，本商品还需补充'+total+'次授权。每点击一次授权一次，可随时结束。':'本次发布'+total+'件，可逐次授权'+total+'次新订单提醒。每次均由你确认，可随时跳过。'):'授权后，确认到账时发送本笔实际到账金额。不授权也不影响提现。'});});
}
const merchantPromptHandlers={
 noopMerchantPrompt(){},
 acceptMerchantPrompt(){const offer=offers.get(this);if(!offer||offer.busy)return;if(offer.userId!==offer.market.getProfile?.()?.userId)return finishMerchantOffer(this,{abandoned:true});offer.busy=true;
  const work=subscribeMerchant(offer.market,offer.wx,offer.kind,offer.referenceId,()=>offers.get(this)===offer);this.setData({merchantReminderBusy:true});
  return work.then(result=>{if(offers.get(this)!==offer)return;if(!result.accepted)return finishMerchantOffer(this,{accepted:offer.accepted});offer.accepted++;offer.remaining--;offer.busy=false;if(!offer.remaining)return finishMerchantOffer(this,{accepted:offer.accepted});this.setData({merchantReminderBusy:false,merchantReminderRemaining:offer.remaining,merchantReminderAccepted:offer.accepted});},error=>{if(offers.get(this)!==offer)return;offer.busy=false;this.setData({merchantReminderBusy:false});offer.market.errorToast(error);});
 },
 skipMerchantPrompt(){if(!offers.get(this)?.busy)finishMerchantOffer(this,{accepted:offers.get(this)?.accepted||0});},
 cancelMerchantPrompt(){finishMerchantOffer(this,{abandoned:true,accepted:offers.get(this)?.accepted||0});},
};
module.exports={subscribeMerchant,offerMerchantSubscription,merchantPromptHandlers};
