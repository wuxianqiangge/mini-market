// Friend cards intentionally use WeChat's native current-page screenshot.
const BRAND='开源集市';
const COVER='/static/home/card0.png';
function friendShare(){return {title:BRAND,path:'/pages/home/index'};}
function timelineShare(){return {title:BRAND,query:'',imageUrl:COVER};}
function showPublicShareMenu(timeline=true){
 if(typeof wx==='undefined'||typeof wx.showShareMenu!=='function')return;
 try{wx.showShareMenu({menus:timeline?['shareAppMessage','shareTimeline']:['shareAppMessage'],withShareTicket:false,fail:()=>{}});}catch{}
 if(!timeline&&typeof wx.hideShareMenu==='function'){
  try{wx.hideShareMenu({menus:['shareTimeline'],fail:()=>{}});}catch{}
 }
}
function publicSharing(kind){
 const handlers={
  enablePublicSharing(){showPublicShareMenu(kind==='home');},
  onShareAppMessage(){return friendShare('home');},
 };
 if(kind==='home')handlers.onShareTimeline=function(){return timelineShare('home');};
 return handlers;
}
module.exports={publicSharing,friendShare,timelineShare,showPublicShareMenu};
