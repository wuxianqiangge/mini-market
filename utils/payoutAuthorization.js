async function authorizePayout({api,wx,alive}){
 if(!wx.canIUse?.('requestMerchantTransfer'))throw Error('请升级微信后开通收款');
 const state=await api.beginPayoutAuthorization();if(!alive())return null;
 if(state.status==='TAKING_EFFECT')return state;
 if(!state.parameters)throw Error('收款授权正在核验，请稍后刷新');
 await new Promise((resolve,reject)=>wx.requestMerchantTransfer({...state.parameters,success:resolve,fail:e=>reject(Error(/cancel/i.test(e?.errMsg||'')?'已取消收款授权，可稍后重新开通':'微信收款授权未完成，请稍后重试'))}));
 if(!alive())return null;
 const verified=await api.syncPayoutAuthorization();return alive()?verified:null;
}
module.exports={authorizePayout};
