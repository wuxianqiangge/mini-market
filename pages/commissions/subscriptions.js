// Called directly from a user tap: no network await before the native panel.
function subscribe(page,api,wx,id,templateId){
 const userId=api.currentUser?.(),generation=page.generation,current=()=>page.live&&generation===page.generation&&userId===api.currentUser?.();
 if(!userId||!id||!templateId||!wx.requestSubscribeMessage)return Promise.resolve({unavailable:true});
 const pending=page.commissionSubscriptionGrant;
 const save=async grant=>{if(!current())return {stale:true};await api.subscribe(grant.id,grant.templateId,grant.key);if(page.commissionSubscriptionGrant===grant)page.commissionSubscriptionGrant=null;return {accepted:true,stale:!current()};};
 if(pending&&pending.userId===userId&&pending.id===id&&pending.templateId===templateId)return save(pending);
 const key=api.key();
 return new Promise((resolve,reject)=>wx.requestSubscribeMessage({tmplIds:[templateId],success:result=>{
  if(!current())return resolve({stale:true});if(result[templateId]!=='accept')return resolve({accepted:false});
  const grant={id,templateId,key,userId};page.commissionSubscriptionGrant=grant;save(grant).then(resolve,reject);
 },fail:()=>reject(Error('微信授权未完成，可稍后重试，不影响悬赏发布'))}));
}
function handlers(api){return {
 enableCommissionReminder(){
  if(this.data.reminderBusy)return;const id=this.publishedId||this.data.c?.id,templateId=this.data.reminderTemplate||this.data.c?.reminder?.templateId,generation=this.generation;
  const work=subscribe(this,api,wx,id,templateId);this.setData({reminderBusy:true});
  return work.then(result=>{if(!this.live||generation!==this.generation||result.stale)return;
   if(result.unavailable){wx.showToast({title:'微信提醒暂不可用，请稍后重试',icon:'none'});return;}
   if(!result.accepted){wx.showToast({title:'未授权，不影响发布；可在详情中开启',icon:'none'});return;}
   wx.showToast({title:'已授权接单提醒',icon:'success'});
   if(this.publishedId)this.openPublished();
   else if(this.data.c)this.setData({c:{...this.data.c,reminder:{...this.data.c.reminder,remaining:Math.max(1,this.data.c.reminder?.remaining||0)}}});
  }).catch(error=>{if(this.live&&generation===this.generation){this.setData({error:'授权记录暂未保存，请点按钮重试，不会重复记录。'});wx.showToast({title:error.message||'提醒开启失败，请重试',icon:'none'});}}).finally(()=>{if(this.live&&generation===this.generation)this.setData({reminderBusy:false});});
 },
};}
module.exports={subscribe,handlers};
