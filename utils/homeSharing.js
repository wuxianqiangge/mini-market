const {publicSharing}=require('./publicSharing');
module.exports=function homeSharing(route,definition){
 const home=route==='pages/home/index',bounty=['pages/bounty/index','pages/commissions/detail'].includes(route);
 const page={...definition,...publicSharing(home||bounty?'home':'other')};
 // Only this explicit public resource page may override the homepage friend card.
 if(route==='pages/commissions/detail'&&typeof definition.onShareAppMessage==='function')page.onShareAppMessage=definition.onShareAppMessage;
 if(route==='pages/commissions/detail'&&typeof definition.onShareTimeline==='function')page.onShareTimeline=definition.onShareTimeline;
 if(!home&&!bounty)delete page.onShareTimeline;
 if(home||bounty){
  const cover=require('./timelineCover'),share=page.onShareTimeline;
  page.prepareTimelineCover=function(){return cover.prepare(this,route);};
  page.onShareTimeline=function(){return {...share.call(this),imageUrl:cover.imageFor(this,route)};};
  const ready=definition.onReady;page.onReady=function(...args){const result=ready?.apply(this,args);this.prepareTimelineCover();return result;};
  for(const name of ['onHide','onUnload']){const original=definition[name];page[name]=function(...args){this._timelineVisible=false;cover.invalidate(this);return original?.apply(this,args);};}
 }
 for(const lifecycle of ['onLoad','onShow']){
  const original=definition[lifecycle];
  page[lifecycle]=function(...args){this.enablePublicSharing();if(lifecycle==='onShow')this._timelineVisible=true;const result=original?.apply(this,args);if(this.prepareTimelineCover){if(result&&typeof result.then==='function')result.then(()=>this.prepareTimelineCover(),()=>{});else this.prepareTimelineCover();}return result;};
 }
 page.goHomeToShare=function(){
  if(typeof wx==='undefined'||typeof wx.switchTab!=='function')return;
  const note=title=>{if(typeof wx.showToast==='function')wx.showToast({title,icon:'none'});};
  try{wx.switchTab({url:'/pages/home/index',success:()=>note('点击右上角「···」分享到朋友圈'),fail:()=>note('请进入首页后再分享到朋友圈')});}catch{note('请进入首页后再分享到朋友圈');}
 };
 return page;
};
