const api=require('../../utils/commissions'),market=require('../../utils/market');
Page(require('../../utils/homeSharing')('pages/commissions/detail',api.page({
 ...require('./subscriptions').handlers(api),
 data:{c:null,note:'',quote:'',claimForm:false,editing:false,goods:[],goodsMore:false,goodsLoading:false,goodsLoaded:false},
 onLoad(options){this.id=options.id||'';this.offerReminder=options.remind==='1';},
 closeReminderPrompt(){if(!this.data.reminderBusy)this.setData({reminderPrompt:false});},
 onShow(){return this.refresh();},
 refresh(){return this.work(async()=>{const generation=this.generation;this.setData({c:null,goods:[],goodsMore:false,goodsLoaded:false});if(!this.id)throw Error('委托链接无效');const c=await api.detail(this.id);if(!this.live||generation!==this.generation)return;this.setData({c:api.decorate(c)});if(this.offerReminder){this.offerReminder=false;if(c.isOwner&&c.reminder?.configured&&!c.reminder.remaining&&['open','in_progress'].includes(c.status))this.setData({reminderPrompt:true});}this.prepareTimelineCover?.();});},
 input(e){if(['note','quote'].includes(e.currentTarget.dataset.field)){this.claimKey=null;this.setData({[e.currentTarget.dataset.field]:e.detail.value});}},
 async showClaim(){const generation=this.generation;if(!await api.auth('/pages/commissions/detail?id='+this.id)||!this.live||generation!==this.generation)return;this.claimSaved=false;this.setData({claimForm:true,editing:false,quote:'',note:''});},
 editResponse(){const r=this.data.c?.response;if(r){this.claimSaved=false;this.setData({claimForm:true,editing:true,note:r.note,quote:r.quoteMinor===null?'':(r.quoteMinor/100).toFixed(2)});}},
 closeForm(){if(!this.data.busy)this.setData({claimForm:false});},
 claim(){if(this.claimSaved)return this.refresh();return this.work(async()=>{
  const generation=this.generation,editing=this.data.editing;if(!await api.auth('/pages/commissions/detail?id='+this.id)||!this.live||generation!==this.generation)return;const value=this.data.quote.trim();if(value&&!/^\d{1,7}(?:\.\d{1,2})?$/.test(value))throw Error('报价最多两位小数，留空按雇主原价');
  const body={note:this.data.note,quoteMinor:value?Math.round(Number(value)*100):null};this.claimKey=this.claimKey||api.key();
  if(editing)await api.response(this.id,body);else await api.claim(this.id,body,this.claimKey);
  this.claimSaved=true;if(!this.live||generation!==this.generation)return;this.claimKey=null;this.setData({claimForm:false,c:{...this.data.c,canClaim:false}});let c;try{c=await api.detail(this.id);}catch{throw Error('接单操作已保存，详情暂时未能刷新，请重新加载，不要重复提交。');}if(!this.live||generation!==this.generation)return;this.setData({c:api.decorate(c)});this.prepareTimelineCover?.();wx.showToast({title:editing?'接单说明已更新':c.isClaimant?'接单成功，已提醒双方':'请求已处理，请查看最新状态',icon:'none'});
 });},
 contact(){const c=this.data.c,peer=c?.isOwner?c.claimant:c?.owner;if(peer)wx.navigateTo({url:'/pages/chat/index?userId='+encodeURIComponent(peer.userId)+'&name='+encodeURIComponent(peer.name)});},
 async action(e){const generation=this.generation,action=e.currentTarget.dataset.action;const yes=await new Promise(resolve=>wx.showModal({title:action==='cancel'?'取消剩余委托需求？':'放弃本次接单？',content:'已有订单仍按原订单规则处理，不会自动退款或删除聊天。',success:r=>resolve(r.confirm),fail:()=>resolve(false)}));if(!yes||!this.live||generation!==this.generation)return;return this.work(async()=>{await api.action(this.id,action);if(!this.live||generation!==this.generation)return;this.setData({c:null,claimForm:false,goods:[],goodsLoaded:false});let c;try{c=await api.detail(this.id);}catch{throw Error('操作已保存，详情暂时未能刷新，请重新加载。');}if(this.live&&generation===this.generation){this.setData({c:api.decorate(c),goods:[],goodsLoaded:false});this.prepareTimelineCover?.();}});},
 republish(){wx.navigateTo({url:'/pages/commissions/publish?from='+encodeURIComponent(this.id)});},
 publishGood(){wx.navigateTo({url:'/pages/release/index'});},
 async browseGoods(){if(!this.data.c?.canBuy)return;const generation=this.generation;await this.loadGoods();const scroll=()=>{if(this.live&&generation===this.generation&&!this.data.error)wx.pageScrollTo?.({selector:'#commission-goods',duration:250,offsetTop:-12});};if(wx.nextTick)wx.nextTick(scroll);else scroll();},
 scrollOrders(){wx.pageScrollTo?.({selector:'#commission-orders',duration:250,offsetTop:-12});},
 loadGoods(){return this.work(async()=>{const c=this.data.c;if(!c?.canBuy)return;const generation=this.generation,r=await market.loadMerchantGoods(c.claimant.userId);if(!this.live||generation!==this.generation)return;this.goodsCursor=r.nextCursor;this.setData({goods:r.items,goodsMore:!!r.nextCursor,goodsLoaded:true});});},
 moreGoods(){return this.work(async()=>{if(!this.goodsCursor||!this.data.c?.canBuy)return;const generation=this.generation,r=await market.loadMerchantGoods(this.data.c.claimant.userId,this.goodsCursor);if(!this.live||generation!==this.generation)return;this.goodsCursor=r.nextCursor;const ids=new Set(this.data.goods.map(g=>g.id));this.setData({goods:[...this.data.goods,...r.items.filter(g=>!ids.has(g.id))],goodsMore:!!r.nextCursor});});},
 openGood(e){wx.navigateTo({url:'/pages/goods/index?id='+encodeURIComponent(e.currentTarget.dataset.id)+'&commissionId='+encodeURIComponent(this.id)});},
 openOrder(e){wx.navigateTo({url:'/pages/orders/index?role='+(this.data.c.isOwner?'buyer':'seller')+'&orderId='+encodeURIComponent(e.currentTarget.dataset.id)});},
 onShareAppMessage(){return api.share(this.data.c);},
 onShareTimeline(){const c=this.data.c,share=api.share(c);return {title:share.title,query:c&&c.moderation==='visible'?'id='+encodeURIComponent(c.id):''};},
})));






