const documents=require('../../shared/legalPolicy');
Page(require('../../utils/homeSharing')('pages/legal/index',{
 data:{document:null,version:documents.version,contact:documents.contact,error:''},
 onLoad(options={}){const kind=options.kind==='privacy'?'privacy':'service';this.kind=kind;this.setData({document:documents[kind]});wx.setNavigationBarTitle({title:documents[kind].title});},
 copyEmail(){wx.setClipboardData({data:documents.contact.email});},
 copyWechat(){wx.setClipboardData({data:documents.contact.wechat});},
 async viewVersions(){
  const market=require('../../utils/market');if(!market.isServer)return;
  try{const versions=await market.loadLegalVersions(this.kind);if(!versions.length)return;wx.showActionSheet({itemList:versions.slice(0,6).map(v=>v.version+(v.version===documents.version?'（当前）':'')),success:async r=>{try{const document=await market.loadLegalDocument(this.kind,versions[r.tapIndex].version);this.setData({document});wx.pageScrollTo({scrollTop:0,duration:200});}catch(e){market.errorToast(e);}}});}catch(e){market.errorToast(e);}
 },
 async withdrawConsent(){
  const market=require('../../utils/market');if(!market.isServer||!market.hasSession?.()){wx.showToast({title:'当前未登录，无需撤回账户同意',icon:'none'});return;}
  wx.showModal({title:'撤回注册同意？',content:'停止新增交易和自选资料公开展示，仍可处理历史订单与资金。法定留存及履约必要记录按相应依据保留。其他查询、删除或注销申请可联系公布的邮箱或微信。',confirmText:'确认撤回',success:async r=>{if(!r.confirm)return;try{await market.withdrawLegal();wx.showToast({title:'已撤回，保留历史业务处理',icon:'none'});}catch(e){market.errorToast(e);}}});
 },
}));
