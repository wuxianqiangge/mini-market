const account=require('../../utils/officialAccount');
Page(require('../../utils/homeSharing')('pages/official/index',{
 data:{account,configured:Boolean(account.name && account.originalId && account.qrImage),nativeStatus:'loading',canDirectOpen:false,openHint:''},
 onLoad(){this.disposed=false;this.opening=false;this.setData({canDirectOpen:typeof wx.openOfficialAccountProfile==='function'});},
 onUnload(){this.disposed=true;},
 openAccount(){
  if(!this.data.configured || this.opening)return;
  if(typeof wx.openOfficialAccountProfile!=='function'){this.previewQr();return;}
  this.opening=true;
  const fallback=()=>{this.opening=false;if(!this.disposed)this.setData({openHint:'当前环境暂不能直接打开，请使用下方二维码，或复制名称到微信搜索。'});};
  try{wx.openOfficialAccountProfile({username:account.originalId,success:()=>{this.opening=false;},fail:fallback,complete:()=>{this.opening=false;}});}catch{fallback();}
 },
 previewQr(){
  if(!this.data.configured)return;
  if(typeof wx.previewImage==='function')wx.previewImage({current:account.qrImage,urls:[account.qrImage],fail:()=>{if(!this.disposed)this.setData({openHint:'请复制名称，在微信搜索服务号。'});}});
 },
 copyName(){
  if(!this.data.configured)return;
  wx.setClipboardData({data:account.name,fail:()=>{if(!this.disposed)this.setData({openHint:'复制未完成，请在微信搜索：'+account.name});}});
 },
 onNativeLoad(event){if(!this.disposed)this.setData({nativeStatus:Number(event?.detail?.status)===0?'available':'unavailable'});},
 onNativeError(){if(!this.disposed)this.setData({nativeStatus:'unavailable'});},
}));
