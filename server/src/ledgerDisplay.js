const minor=value=>BigInt(value||'0');
const money=value=>{const n=minor(value),a=n<0n?-n:n;return (n<0n?'-':'')+(a/100n)+'.'+String(a%100n).padStart(2,'0');};
export function ledgerDisplay(row){
 const known=Array.isArray(row.before_values)&&Array.isArray(row.after_values);
 const before=(row.before_values||[]).map(minor),after=(row.after_values||[]).map(minor);
 let start=before.reduce((a,b)=>a+b,0n),end=after.reduce((a,b)=>a+b,0n),balanceLabel='账户积分（含冻结）';
 const cash=minor(row.payment_wechat),wechat=row.payment_channel==='WECHAT';
 const titles={'sale-reserved':'订单已付款，收入待结算','sale-completed':'交易完成，收益到账','sale-refunded':'订单退款，收入退回买家','purchase':'购买商品','purchase-refunded':'退款已完成','withdrawal-reserved':'申请提现','withdrawal-paid':'提现已完成','withdrawal-rejected':'提现退回','admin-correction':'平台调整积分','sale-settlement-reversed':'售后退款，扣回收益','points-issued':'积分入账'};
 let title=titles[row.kind]||'积分变动',note='',tone='transfer';
 if(row.kind==='purchase'&&wechat){start-=cash;note='微信付款 '+money(cash)+' 元'+(minor(row.withdrawable_delta)<0n?'，收益支付 '+money(-minor(row.withdrawable_delta))+' 积分':'');}
 if(row.kind==='purchase-refunded'&&wechat){end-=cash;note='微信退款 '+money(cash)+' 元，按原路退回';}
 if(row.kind==='sale-completed'){balanceLabel='收益积分（含冷静期）';start=before[3]||0n;end=after[3]||0n;note='本单收入已转入收益';}
 if(row.kind==='sale-reserved'){tone='pending';note='这笔收入暂不可用，交易完成后结算';}
 if(row.kind==='withdrawal-reserved'){
  title=row.withdrawal_status==='failed'?'提现失败，等待处理':row.withdrawal_status==='unknown'?'提现结果待核查':'申请提现';tone=row.withdrawal_status==='failed'?'expense':'pending';
  note='申请 '+money(row.withdrawal_amount)+' 积分，已冻结，账户总积分不变';
 }
 if(row.kind==='withdrawal-paid')note='到账 '+money(row.withdrawal_net)+' 元，手续费 '+money(row.withdrawal_fee)+' 积分';
 if(row.kind==='withdrawal-rejected'){note='提现申请未通过，冻结的积分已退回收益';tone='pending';}
 const change=end-start;if(tone==='transfer')tone=change>0n?'income':change<0n?'expense':'transfer';
 return {title,note,balanceLabel,beforeText:known?money(start):'暂无记录',afterText:known?money(end):'暂无记录',changeText:change===0n?'余额不变':(change>0n?'+':'')+money(change),tone,known};
}
