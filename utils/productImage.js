const {getLocalFileSize}=require('./imageCompression');
module.exports=async function prepareProductImage(src){
 const info=await new Promise((resolve,reject)=>wx.getImageInfo({src,success:resolve,fail:()=>reject(Error('无法读取图片，请重新选择'))}));
 const size=await getLocalFileSize(src);
 if(info.width<=640&&info.height<=640&&size<50000&&['jpeg','jpg','png','webp'].includes(info.type))return src;
 return new Promise((resolve,reject)=>wx.navigateTo({url:'/pages/imageCrop/index',
  events:{complete:r=>resolve(r.path),cancel:()=>reject(Object.assign(Error('已取消图片处理'),{cancelled:true}))},
  success:r=>r.eventChannel.emit('source',{src,width:info.width,height:info.height,crop:info.width>640||info.height>640}),
  fail:()=>reject(Error('无法打开图片处理界面，请重试'))
 }));
};
