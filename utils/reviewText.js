function reviewTextLength(text){return Array.from(String(text||'').trim()).length;}
function shippingText(ms){return ms===null||ms===undefined?'暂无数据':Number(ms)<60000?'不足1分钟':Number(ms)<3600000?Math.round(Number(ms)/60000)+'分钟':(Number(ms)/3600000).toFixed(1)+'小时';}
module.exports={reviewTextLength,shippingText};
