module.exports=function beijingTime(value,timeOnly=false){
 const stamp=typeof value==='number'?value:Date.parse(value);const d=new Date(stamp+8*3600000);if(!Number.isFinite(d.getTime()))return '';
 const p=n=>String(n).padStart(2,'0'),time=p(d.getUTCHours())+':'+p(d.getUTCMinutes());
 return timeOnly?time:d.getUTCFullYear()+'年'+p(d.getUTCMonth()+1)+'月'+p(d.getUTCDate())+'日 '+time;
};
