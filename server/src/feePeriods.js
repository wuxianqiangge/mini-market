import {transaction} from './db.js';
import {fail} from './security.js';
import {statisticsPeriods} from './statisticsPeriods.js';
import {businessPeriod} from './businessPeriods.js';
export async function feePeriods(query){
 const {day,month,from,to,windows}=statisticsPeriods(query);
 const channel=query.get('channel')||'all';
 const includeBusiness=query.get('business')==='1';
 if(!['all','wechat','manual'].includes(channel))fail('请选择全部、微信或手工转账');
 if(includeBusiness&&channel!=='all')fail('平台收益统计需合计微信和手工打款');
 return transaction(async db=>{
  const sql=`SELECT coalesce(sum(amount),0)::text amount,coalesce(sum(net),0)::text net,coalesce(sum(fee),0)::text fee,count(*)::text count FROM withdrawals WHERE status='paid' AND settled_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND settled_at<(($2::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')`+(channel==='all'?'':' AND payout_channel=$3');
  const records={};for(const w of windows){const paid=(await db.query(sql,channel==='all'?[w.start,w.end]:[w.start,w.end,channel])).rows[0];records[w.key]=includeBusiness?{...paid,...await businessPeriod(db,w.start,w.end,paid)}:paid;}
  return {day,month,from,to,channel,business:includeBusiness,range:null,...records};
 },true);
}
