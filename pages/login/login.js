const market = require('../../utils/market');
Page(require('../../utils/homeSharing')('pages/login/login',{
 data:{loading:false},
 async login(){
  if(this.data.loading)return;
  if(!market.isServer){wx.showModal({title:'本机演示',content:'演示模式不执行真实登录，请返回集市。',showCancel:false});return;}
  this.setData({loading:true});
  try{if(!market.hasSession?.())await market.restoreLogin();else await market.refresh();const profile=market.getProfile();if(!profile || !profile.nickname||!market.hasAcceptedLegal?.())wx.redirectTo({url:'/pages/profile/setup'});else wx.switchTab({url:'/pages/my/index'});}
  catch(error){if(error.code==='REGISTRATION_REQUIRED')wx.redirectTo({url:'/pages/profile/setup'});else market.errorToast(error);}
  finally{this.setData({loading:false});}
 },
 openRules(){wx.navigateTo({url:'/pages/setting/index'});},
}));
