export const defaults=Object.freeze({payout_auto_enabled:true,new_user_days:7,new_trade_max:10000,trade_max:30000,new_daily_max:30000,withdraw_min:1000,withdraw_max:20000,withdraw_daily_max:30000,withdraw_daily_count:2,withdraw_fee_bps:1500,cooling_days:3,cancel_limit:3,cancel_window_minutes:30,cancel_block_minutes:180,pair_limit:5,reciprocal_limit:2,support_wechat:'xxxxxxxxx',orders_open:true,withdrawals_open:true,settlements_open:true});
export function tradeLimit({ageDays,amountMinor,dailyMinor=0},p){
  if(!Number.isSafeInteger(amountMinor) || amountMinor<1) return '交易金额无效';
  const fresh=ageDays<p.new_user_days;
  if((fresh?p.new_trade_max:p.trade_max)>0 && amountMinor>(fresh?p.new_trade_max:p.trade_max)) return `单笔交易超过${(fresh?p.new_trade_max:p.trade_max)/100}积分限额`;
  if(fresh && p.new_daily_max>0 && dailyMinor+amountMinor>p.new_daily_max)return '新用户每日交易额度已用完';
  return null;
}
export function withdrawalLimit({amountMinor,dailyMinor=0,dailyCount=0},p){
  if(!Number.isSafeInteger(amountMinor) || amountMinor<1)return '提现金额须为正整数最小单位';
  if(amountMinor<p.withdraw_min)return `单笔提现最低${p.withdraw_min/100}积分`;
  if(p.withdraw_max>0 && amountMinor>p.withdraw_max)return `单笔提现最高${p.withdraw_max/100}积分`;
  if(p.withdraw_daily_max>0 && dailyMinor+amountMinor>p.withdraw_daily_max)return '每日提现累计限额已用完';
  if(p.withdraw_daily_count>0 && dailyCount>=p.withdraw_daily_count)return '每日提现次数已用完';
  return null;
}
export function evaluateSignals(s,p){
  const reasons=[];
  if(s.sameIp)reasons.push({code:'SHARED_NETWORK',hold:false,note:'同网络，仅提示，不据此封号'});
  if(p.reciprocal_limit>0 && (s.reciprocalCount || 0)>=p.reciprocal_limit)reasons.push({code:'RECIPROCAL_TRADES',hold:true,note:'24小时内反向互相交易达到阈值'});
  if(p.pair_limit>0 && (s.pairCount || 0)>=p.pair_limit)reasons.push({code:'FREQUENT_PAIR',hold:true,note:'同买卖双方24小时交易频繁'});
  if(s.newHighValue)reasons.push({code:'NEW_HIGH_VALUE',hold:true,note:'新账号快速产生接近单笔上限的交易'});
  if(s.priceOutlier)reasons.push({code:'PRICE_OUTLIER',hold:false,note:'价格偏离历史同名成交，仅提示'});
  return {hold:reasons.some(r=>r.hold),reasons};
}
export function parseDelivery(body){
  const proof={};
  for(const key of ['game','gameServer','recipient','description']){
    if(typeof body[key]!=='string' || !body[key].trim() || body[key].length>(key==='description'?1000:100))throw new Error('请填写游戏、区服、接收账号和交付说明');
    proof[key]=body[key].trim();
  }
  return proof;
}
