// A missing or undecodable variant retries its original URL once. Never repeat a failed original.
module.exports=function imageFallback(event){
 const {field,original}=event.currentTarget.dataset;
 if(typeof original!=='string' || !original || !/^(?:(?:goods|results|orders|notices|chats)\[\d+\]|good)\.(?:listImage|sellerAvatarThumb|avatarThumb)$/.test(field || ''))return;
 const keys=field.replace(/\[(\d+)\]/g,'.$1').split('.'),thumbKey=keys.pop();let record=this.data;
 for(const key of keys)record=record?.[key];
 const originalKey={listImage:'image',sellerAvatarThumb:'sellerAvatar',avatarThumb:'avatar'}[thumbKey];
 // Image errors may arrive after a list refresh or privacy redaction reused this row index.
 if(record?.[originalKey]===original && record[thumbKey] && record[thumbKey]!==original)this.setData({[field]:original});
};
