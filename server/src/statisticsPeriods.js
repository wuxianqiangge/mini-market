import {fail} from './security.js';
export function validStatisticsDate(value){
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number(value.slice(0,4))>=2000&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
}
export function statisticsPeriods(query,now=Date.now()){
 const today=new Date(now+8*3600000).toISOString().slice(0,10),day=query.get('day')||today,month=query.get('month')||day.slice(0,7),from=query.get('from')||'',to=query.get('to')||'';
 if(!validStatisticsDate(day)||!/^\d{4}-\d{2}$/.test(month)||Number(month.slice(0,4))<2000||Number(month.slice(5))<1||Number(month.slice(5))>12)fail('请选择有效日期和月份');
 if((from||to)&&(!validStatisticsDate(from)||!validStatisticsDate(to)))fail('请填写有效的区间开始和结束日期');
 if(from&&from>to)fail('开始日期不能晚于结束日期');
 const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
 return {day,month,from,to,windows:[{key:'daily',start:day,end:day},{key:'monthly',start:month+'-01',end:monthEnd},...(from?[{key:'range',start:from,end:to}]:[])]};
}
