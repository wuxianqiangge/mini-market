const market=require('../../utils/market');
Page(require('../../utils/homeSharing')('pages/profile/closed',{
 data:{retrying:false},
 async retryLogin(){
  if(this.data.retrying)return;this.setData({retrying:true});
  try{
   await market.refresh({includeCatalog:false});
   if(market.isClosed?.())return;
   if(typeof getApp==='function')getApp().onShow?.({path:'pages/home/index'});
   wx.switchTab({url:'/pages/home/index'});
  }catch(error){market.errorToast(error);}finally{this.setData({retrying:false});}
 }
}));
