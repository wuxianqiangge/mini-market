const api=require('../../utils/commissions');
Page(require('../../utils/homeSharing')('pages/commissions/publish',api.page({
 ...require('./subscriptions').handlers(api),
 data:{types:api.TYPES,type:'monster',title:'',description:'',conditions:'',quantity:'1',people:'1',timeRequirement:'',budget:'',hours:'24',maxHours:168,maxActive:5,ready:false,publishedId:''},
 onLoad(options){this.sourceId=options.from||'';this.setData({type:api.TYPES.some(t=>t.value===options.type)?options.type:'monster',title:(options.title||'').slice(0,40)});},
 onShow(){if(this.publishedId){this.setData({publishedId:this.publishedId});return;}return this.work(async()=>{const generation=this.generation;if(!await api.auth('/pages/commissions/publish')||!this.live||generation!==this.generation)return;const rules=await api.settings();if(!this.live||generation!==this.generation)return;this.setData({ready:true,reminderTemplate:rules.wechat?.configured?rules.wechat.templateId:'',maxHours:rules.maxHours,maxActive:rules.maxActive,hours:String(Math.min(Number(this.data.hours),rules.maxHours))});if(this.sourceId&&!this.prefilled){const c=await api.detail(this.sourceId);if(!this.live||generation!==this.generation)return;this.prefilled=true;this.setData({type:c.type,title:c.title,description:c.description,conditions:c.details.conditions||'',quantity:String(c.quantity),people:String(c.details.people||1),timeRequirement:c.details.timeRequirement||'',budget:c.budgetMinor===null?'':(c.budgetMinor/100).toFixed(2)});}});},
 input(e){const field=e.currentTarget.dataset.field;if(!['title','description','conditions','quantity','people','timeRequirement','budget','hours'].includes(field))return;this.requestId=null;this.setData({[field]:e.detail.value});},
 chooseType(e){this.requestId=null;this.setData({type:e.currentTarget.dataset.type});},
 openPublished(){const id=this.publishedId||this.data.publishedId;if(!id)return;wx.redirectTo({url:'/pages/commissions/detail?id='+encodeURIComponent(id)+'&remind=1',fail:()=>{if(this.live)this.setData({error:'悬赏已发布，暂时无法打开详情，请重试查看。'});}});},
 publish(){if(this.publishedId||this.data.publishedId)return this.openPublished();return this.work(async()=>{
  const generation=this.generation;if(!await api.auth('/pages/commissions/publish')||!this.live||generation!==this.generation)return;
  const d=this.data,budget=d.budget.trim();if(budget&&!/^\d{1,7}(?:\.\d{1,2})?$/.test(budget))throw Error('预算最多两位小数，留空为面议');
  const body={type:d.type,title:d.title,description:d.description,quantity:Number(d.quantity),hours:Number(d.hours),budgetMinor:budget?Math.round(Number(budget)*100):null,details:d.type==='monster'?{conditions:d.conditions}:d.type==='companion'?{people:Number(d.people),timeRequirement:d.timeRequirement}:{}};
  this.requestId=this.requestId||api.key();const r=await api.create(body,this.requestId);this.publishedId=r.id;if(!this.live||generation!==this.generation)return;this.requestId=null;this.setData({publishedId:r.id});
  this.openPublished();
 });},
})));



