// Shared hall controller; both list and request state remain per-page.
module.exports=function commissionHall(api){return api.page({
 data:{types:api.TYPES,type:'all',sort:'latest',items:[],more:false,hidden:false},
 onShow(){return this.refresh();},
 async refresh(){this.generation=(this.generation||0)+1;this.cursor=null;this.loading=false;this.setData({items:[],more:false});return this.fetchMore();},
 async fetchMore(){if(this.loading)return;this.loading=true;const generation=this.generation;this.setData({busy:true,error:''});try{const r=await api.list({type:this.data.type,sort:this.data.sort,cursor:this.cursor});if(!this.live||generation!==this.generation)return;this.cursor=r.nextCursor;const ids=new Set(this.data.items.map(i=>i.id));this.setData({hidden:r.hidden===true,items:r.hidden?[]:[...this.data.items,...r.items.filter(c=>!ids.has(c.id)).map(api.decorate)],more:!r.hidden&&!!r.nextCursor});this.prepareTimelineCover?.();}catch(e){if(this.live&&generation===this.generation)this.setData({error:e.message});}finally{if(generation===this.generation){this.loading=false;this.setData({busy:false});}}},
 chooseType(e){const type=e.currentTarget.dataset.type;if(type===this.data.type)return;this.setData({type});return this.refresh();},
 chooseSort(e){const sort=e.currentTarget.dataset.sort;if(sort===this.data.sort)return;this.setData({sort});return this.refresh();},
 onReachBottom(){if(this.data.more)return this.fetchMore();},
 publish(){if(!this.data.hidden)wx.navigateTo({url:'/pages/commissions/publish'});},
 mine(){if(!this.data.hidden)wx.navigateTo({url:'/pages/commissions/mine'});},
});};

