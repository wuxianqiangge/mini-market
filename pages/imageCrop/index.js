const {getLocalFileSize}=require('../../utils/imageCompression');
Page(require('../../utils/homeSharing')('pages/imageCrop/index',{
 data:{src:'',displayWidth:280,displayHeight:280,x:0,y:0,boxWidth:280,boxHeight:280,crop:true,busy:false},
 onLoad(){this.channel=this.getOpenerEventChannel();this.channel.on('source',async source=>{
  this.source=source;const width=Math.min(320,wx.getWindowInfo().windowWidth-40),scale=width/source.width;
  const actualScale=Math.min(scale,420/source.height);
  const w=Math.max(1,Math.round(source.width*actualScale)),h=Math.max(1,Math.round(source.height*actualScale));
  this.setData({src:source.src,crop:source.crop,displayWidth:w,displayHeight:h,boxWidth:w,boxHeight:h});
  if(!source.crop){this.setData({busy:true});this.pendingCompress=true;if(this.ready)this.finish();}
 });},
 onReady(){this.ready=true;if(this.pendingCompress)this.finish();},
 onUnload(){if(!this.completed)this.channel?.emit('cancel');},
 moved(e){this.setData({x:Math.max(0,Math.min(e.detail.x,this.data.displayWidth-this.data.boxWidth)),y:Math.max(0,Math.min(e.detail.y,this.data.displayHeight-this.data.boxHeight))});},
 resize(e){const key=e.currentTarget.dataset.key,max=key==='boxWidth'?this.data.displayWidth:this.data.displayHeight;this.setData({[key]:Math.max(1,Math.round(max*e.detail.value/100)),x:0,y:0});},
 async finish(){
  if(this.encoding||!this.source)return;this.encoding=true;this.setData({busy:true});
  try{
   const result=await new Promise(resolve=>wx.createSelectorQuery().in(this).select('#output').fields({node:true}).exec(r=>resolve(r[0])));
   if(!result?.node)throw Error('当前微信无法处理图片，请更新后重试');
   const canvas=result.node,image=canvas.createImage();await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(Error('图片无法解码'));image.src=this.source.src;});
   const sx=this.data.x/this.data.displayWidth*this.source.width,sy=this.data.y/this.data.displayHeight*this.source.height;
   const sw=this.data.boxWidth/this.data.displayWidth*this.source.width,sh=this.data.boxHeight/this.data.displayHeight*this.source.height;
   let path;
   for(const [edge,quality] of [[640,.65],[640,.5],[640,.35],[512,.35],[400,.3],[320,.25]]){
    const scale=Math.min(1,edge/sw,edge/sh);canvas.width=Math.max(1,Math.round(sw*scale));canvas.height=Math.max(1,Math.round(sh*scale));
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,sx,sy,sw,sh,0,0,canvas.width,canvas.height);
    const exported=await new Promise((resolve,reject)=>wx.canvasToTempFilePath({canvas,fileType:'jpg',quality,success:resolve,fail:reject},this));
    if(await getLocalFileSize(exported.tempFilePath)<50000){path=exported.tempFilePath;break;}
   }
   if(!path)throw Error('图片仍超过50KB，请缩小选择区域或换一张图片');
   this.completed=true;this.channel.emit('complete',{path});wx.navigateBack();
  }catch(e){wx.showModal({title:'图片处理失败',content:e.message||'请重新选择图片',showCancel:false});}finally{this.encoding=false;this.setData({busy:false});}
 },cancel(){wx.navigateBack();}
}));
