// Public content only. Rendering stays local; no screenshot/upload/network API.
const FALLBACK='/static/home/card0.png';
const text=(s,n=180)=>String(s||'').replace(/[\r\n\t]+/g,' ').slice(0,n);
function coverModel(route,data={}){
 if(route==='pages/commissions/detail'){
  const c=data.c;if(!c||c.moderation!=='visible')return null;
  return {heading:'委托悬赏',tag:text(c.typeLabel,12),title:text(c.title,40),description:text(c.description),budget:text(c.budgetText,30),status:text(c.statusLabel,12)};
 }
 if(route==='pages/bounty/index')return {heading:'委托悬赏',tag:'免费发布 · 一人接单',title:'让你的游戏需求，被看见',description:'找怪物、找陪陪，或者发布其他游戏需求。',rows:(data.items||[]).slice(0,2).map(c=>({title:text(c.title,40),meta:text(c.typeLabel,12),budget:text(c.budgetText,30)}))};
 if(route==='pages/home/index')return {heading:'开源集市',tag:'开源集市',title:'发现好物，分享收藏',description:'浏览商品，和卖家聊聊。',rows:(data.goods||[]).slice(0,2).map(g=>({title:text(g.name,40),meta:text(g.category,12),budget:text(g.price,16)+' 元'}))};
 return null;
}
function rounded(ctx,x,y,w,h,r,color){ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(x+r,y);ctx.lineTo(x+w-r,y);ctx.quadraticCurveTo(x+w,y,x+w,y+r);ctx.lineTo(x+w,y+h-r);ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);ctx.lineTo(x+r,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-r);ctx.lineTo(x,y+r);ctx.quadraticCurveTo(x,y,x+r,y);ctx.closePath();ctx.fill();}
function lines(ctx,value,x,y,width,size,count,color,weight='normal'){
 ctx.fillStyle=color;ctx.font=weight+' '+size+'px sans-serif';const chars=[...text(value)],rows=[];let row='';
 for(const ch of chars){if(row&&ctx.measureText(row+ch).width>width){rows.push(row);row=ch;}else row+=ch;}
 if(row)rows.push(row);rows.slice(0,count).forEach((s,i)=>{if(i===count-1&&rows.length>count){while(s&&ctx.measureText(s+'…').width>width)s=s.slice(0,-1);s+='…';}ctx.fillText(s,x,y+i*(size+12));});
}
function drawCover(ctx,m){
 ctx.fillStyle='#f8f6f0';ctx.fillRect(0,0,600,600);rounded(ctx,24,24,552,124,24,'#203d32');
 lines(ctx,m.heading,48,72,500,28,1,'#ffffff','bold');lines(ctx,m.tag,48,112,500,18,1,'#ddc99d');
 rounded(ctx,24,168,552,372,24,'#ffffff');lines(ctx,m.title,56,218,488,30,2,'#203d32','bold');
 if(m.rows){lines(ctx,m.description,56,306,488,19,2,'#647269');m.rows.forEach((r,i)=>{const y=386+i*80;lines(ctx,r.title,56,y,480,23,1,'#203d32','bold');lines(ctx,r.meta,56,y+29,220,17,1,'#647269');lines(ctx,r.budget,322,y+29,220,22,1,'#b44d20','bold');});if(!m.rows.length)lines(ctx,'发布一条需求，等待懂你的人',56,418,480,23,2,'#b44d20');}
 else{lines(ctx,m.description,56,310,488,22,4,'#52645b');lines(ctx,m.budget,56,492,320,32,1,'#b44d20','bold');lines(ctx,m.status,416,492,128,19,1,'#456a55');}
 lines(ctx,'游戏里的小事，在这里找到回应',48,576,504,18,1,'#67766b');
}
function signature(route,data){const model=coverModel(route,data);return model?JSON.stringify(model):'';}
function imageFor(page,route){const key=signature(route,page?.data);return key&&page?._timelineCover?.key===key?page._timelineCover.path:FALLBACK;}
function invalidate(page){page._timelineGeneration=(page._timelineGeneration||0)+1;page._timelineCover=null;page._timelinePendingKey=null;}
function prepare(page,route){
 if(typeof wx==='undefined'||!wx.createSelectorQuery||!wx.canvasToTempFilePath)return Promise.resolve();
 const model=coverModel(route,page.data),key=model?JSON.stringify(model):'';
 if(!key){invalidate(page);return Promise.resolve();}
 if(page._timelineCover?.key===key||page._timelinePendingKey===key)return page._timelineWork||Promise.resolve();
 const generation=page._timelineGeneration=(page._timelineGeneration||0)+1;page._timelinePendingKey=key;
 const current=()=>page._timelineVisible!==false&&generation===page._timelineGeneration&&key===signature(route,page.data);
 const work=(page._timelineWork||Promise.resolve()).catch(()=>{}).then(async()=>{
  if(!current())return;
  const canvas=await new Promise(resolve=>{const read=()=>{try{wx.createSelectorQuery().in(page).select('#timeline-cover').fields({node:true,size:true}).exec(r=>resolve(r?.[0]?.node));}catch{resolve(null);}};if(wx.nextTick)wx.nextTick(read);else read();});
  if(!canvas||!current())return;canvas.width=600;canvas.height=600;drawCover(canvas.getContext('2d'),model);
  const result=await new Promise((resolve,reject)=>wx.canvasToTempFilePath({canvas,fileType:'jpg',quality:0.86,destWidth:600,destHeight:600,success:resolve,fail:reject},page));
  if(current()&&result.tempFilePath)page._timelineCover={key,path:result.tempFilePath};
 }).catch(()=>{}).finally(()=>{if(generation===page._timelineGeneration)page._timelinePendingKey=null;});
 page._timelineWork=work;return work;
}
module.exports={coverModel,drawCover,prepare,imageFor,invalidate};
