const api=require('../../utils/commissions'),market=require('../../utils/market');
Page(require('../../utils/homeSharing')('pages/commissions/mine',api.page({
 data:{scope:'mine',status:'all',items:[],more:false,needsRegistration:false,statuses:[{value:'all',label:'全部'},{value:'open',label:'悬赏中'},{value:'in_progress',label:'进行中'},{value:'completed',label:'已完成'},{value:'cancelled',label:'已取消'},{value:'expired',label:'已过期'}]},
 onLoad(options){if(options.scope==='claims')this.setData({scope:'claims'});},
 async onShow(){const generation=this.generation;if(!market.hasSession?.()){this.setData({needsRegistration:true,items:[]});return;}this.setData({needsRegistration:false});try{await market.refresh?.({includeCatalog:false,maxAge:5000});if(!this.live||generation!==this.generation)return;if(!market.hasSession?.()){this.setData({needsRegistration:true,items:[],error:''});return;}return this.refresh();}catch(error){if(!this.live||generation!==this.generation)return;if(error.status===401||error.code==='AUTH_REQUIRED')this.setData({needsRegistration:true,items:[],error:''});else this.setData({error:error.message||'连接失败，请重试'});}},
 async refresh(){this.generation=(this.generation||0)+1;this.cursor=null;this.loading=false;this.setData({items:[],more:false});return this.fetchMore();},
 async fetchMore(){if(this.loading||this.data.needsRegistration)return;this.loading=true;const generation=this.generation;this.setData({busy:true,error:''});try{const r=await api.list({scope:this.data.scope,status:this.data.status,cursor:this.cursor});if(!this.live||generation!==this.generation)return;this.cursor=r.nextCursor;const ids=new Set(this.data.items.map(i=>i.id));this.setData({items:[...this.data.items,...r.items.filter(c=>!ids.has(c.id)).map(api.decorate)],more:!!r.nextCursor});}catch(e){if(this.live&&generation===this.generation){if(e.status===401||e.code==='AUTH_REQUIRED')this.setData({needsRegistration:true,items:[],error:'',more:false});else this.setData({error:e.message});}}finally{if(generation===this.generation){this.loading=false;this.setData({busy:false});}}},
 chooseScope(e){const scope=e.currentTarget.dataset.scope;if(scope===this.data.scope)return;this.setData({scope});return this.refresh();},
 chooseStatus(e){const status=e.currentTarget.dataset.status;if(status===this.data.status)return;this.setData({status});return this.refresh();},
 onReachBottom(){if(this.data.more)return this.fetchMore();},
 register(){wx.navigateTo({url:'/pages/profile/setup?returnTo='+encodeURIComponent('/pages/commissions/mine?scope='+this.data.scope)});},
 publish(){wx.navigateTo({url:'/pages/commissions/publish'});},
})));

