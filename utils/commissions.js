const market=require('./market');
const TYPES=[{value:'monster',label:'怪物悬赏',short:'怪物'},{value:'companion',label:'陪陪悬赏',short:'陪陪'},{value:'other',label:'其他悬赏',short:'其他'}];
function call(path,method='GET',body,key){if(!market.commissionRequest)return Promise.reject(Error('委托悬赏需要连接服务器'));return market.commissionRequest('/commissions'+path,method,body,key);}
function query(values){return Object.entries(values).filter(([,v])=>v!==undefined&&v!==null&&v!=='').map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&');}
function money(value){if(value===null||value===undefined)return '面议';return (Number(value)/100).toFixed(2)+' 元';}
function decorate(c){return {...c,budgetText:money(c.budgetMinor),quotePlaceholder:c.budgetMinor===null||c.budgetMinor===undefined?'面议':(Number(c.budgetMinor)/100).toFixed(2),createdText:require('./beijingTime')(c.createdAt),expiryText:require('./beijingTime')(c.expiresAt),
 remainingText:c.status==='open'?Math.max(0,Math.ceil((c.expiresAt-Date.now())/3600000))+'小时内有效':c.statusLabel};}
async function auth(returnTo){if(market.hasSession?.())await market.refresh?.({includeCatalog:false,maxAge:5000});return require('./marketAccess').requireTradingProfile(returnTo);}
function page(definition){
 const show=definition.onShow,hide=definition.onHide,unload=definition.onUnload;
 return {...definition,data:{busy:false,error:'',...definition.data},
  onShow(...args){this.live=true;this.generation=(this.generation||0)+1;this.workToken=null;this.working=false;this.setData({busy:false,reminderBusy:false});return show?.apply(this,args);},
  onHide(...args){this.live=false;this.generation=(this.generation||0)+1;this.workToken=null;this.working=false;this.loading=false;return hide?.apply(this,args);},
  onUnload(...args){this.live=false;this.generation=(this.generation||0)+1;this.workToken=null;this.working=false;this.loading=false;return unload?.apply(this,args);},
  async work(action){if(this.working)return;this.working=true;const token=this.workToken={},generation=this.generation;this.setData({busy:true,error:''});try{return await action();}catch(e){if(this.live&&generation===this.generation){this.setData({error:e.message||'加载失败，请重试'});market.errorToast?.(e);}}finally{if(this.workToken===token){this.working=false;if(this.live&&generation===this.generation)this.setData({busy:false});}}},
  openDetail(e){wx.navigateTo({url:'/pages/commissions/detail?id='+encodeURIComponent(e.currentTarget.dataset.id)});},
 };
}
module.exports={TYPES,call,query,money,decorate,auth,page,currentUser:()=>market.getProfile?.()?.userId,key:()=>market.requestKey?.()||'C'+Date.now()+'_'+Math.random().toString(36).slice(2),
 list:params=>call('?'+query(params)),detail:id=>call('/'+encodeURIComponent(id)),settings:()=>call('/settings'),
 create:(body,key)=>call('','POST',body,key),claim:(id,body,key)=>call('/'+encodeURIComponent(id)+'/claim','POST',body,key),
 subscribe:(id,templateId,grantKey)=>call('/'+encodeURIComponent(id)+'/subscription','POST',{templateId,grantKey}),
 response:(id,body)=>call('/'+encodeURIComponent(id)+'/response','POST',body),action:(id,action)=>call('/'+encodeURIComponent(id)+'/action','POST',{action}),
 checkout:(id,goodId,expectedPriceMinor,key)=>call('/'+encodeURIComponent(id)+'/checkout','POST',{goodId,expectedPriceMinor},key),
 share(c){return c&&c.moderation==='visible'?{title:(c.typeLabel||'委托悬赏')+'｜'+c.title+' · '+money(c.budgetMinor),path:'/pages/commissions/detail?id='+encodeURIComponent(c.id)}:{title:'委托悬赏',path:'/pages/bounty/index'};},
};

