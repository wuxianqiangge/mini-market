const market=require('../../utils/market');
Page(require('../../utils/homeSharing')('pages/merchant/index',{

 data:{profile:null,goods:[],reviews:[],tab:'goods',error:'',loading:false,hasMore:false},
 onLoad(options){this.id=options.id;this.generation=0;},
 onShow(){this.visible=true;this.reload();},
 onHide(){this.visible=false;this.generation++;},
 onUnload(){this.onHide();},
 async onPullDownRefresh(){try{await this.reload();}finally{wx.stopPullDownRefresh();}},
 async reload(){
  const generation=++this.generation;this.cursors={goods:null,reviews:null};this.more={goods:true,reviews:true};this.busy=false;
  this.setData({goods:[],reviews:[],error:'',loading:true,profile:null});
  
  try{const p=await market.loadMerchant(this.id);if(generation!==this.generation||!this.visible)return;
   const ms=p.averageShipMs;
   this.setData({profile:{...p,shippingText:!p.statsReady?'统计中':ms===null?'暂无数据':Number(ms)<60000?'不足1分钟':Number(ms)<3600000?Math.round(Number(ms)/60000)+'分钟':(Number(ms)/3600000).toFixed(1)+'小时'}});
   
   await this.loadPage();
  }catch(e){if(generation===this.generation&&this.visible){this.setData({error:e.message||'读取失败',profile:null});}}
  finally{if(generation===this.generation)this.setData({loading:false});}
 },
 async loadPage(){
  const tab=this.data.tab,generation=this.generation;if(this.busy||!this.more?.[tab])return;this.busy=true;
  try{const result=await (tab==='goods'?market.loadMerchantGoods(this.id,this.cursors[tab]):market.loadMerchantReviews(this.id,this.cursors[tab]));
   if(!this.visible||generation!==this.generation)return;
   this.cursors[tab]=result.nextCursor;this.more[tab]=!!result.nextCursor;
   this.setData({[tab]:[...this.data[tab],...result.items],hasMore:this.more[this.data.tab]});
  }catch(e){if(this.visible&&generation===this.generation){if(e.status===404){this.setData({profile:null,goods:[],reviews:[]});}this.setData({error:e.message||'读取失败'});}}
  finally{if(generation===this.generation){this.busy=false;if(tab!==this.data.tab&&!this.data[this.data.tab].length&&this.more[this.data.tab])this.loadPage();}}
 },
 async chooseTab(e){const tab=e.currentTarget.dataset.tab;if(tab===this.data.tab)return;this.setData({tab,hasMore:this.more?.[tab]||false});if(!this.data[tab].length)await this.loadPage();},
 onReachBottom(){this.loadPage();},
 openGood(e){wx.navigateTo({url:'/pages/goods/index?id='+encodeURIComponent(e.currentTarget.dataset.id)});},
 onImageError(e){require('../../utils/imageFallback').call(this,e);},
}));
