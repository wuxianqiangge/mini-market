const fail=message=>{throw Object.assign(new Error(message),{status:400});};
export function validateCorrection(b){
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(b?.requestId || ''))fail('调整申请编号无效');
 if(!Number.isSafeInteger(b.amountMinor) || !b.amountMinor || Math.abs(b.amountMinor)>1000000)fail('每次调整须为0.01至10000元，最多两位小数');
 for(const [key,min,max] of [['reason',1,Infinity],['evidence',1,Infinity],['externalReference',6,200]])if(typeof b[key]!=='string' || b[key].trim().length<min || b[key].length>max)fail('请填写完整调整原因、核验凭据和唯一凭证编号');
 if(!/^U[0-9]{6,}$/.test(b.expectedUserCode || '') || !/^(0|[1-9][0-9]*)$/.test(b.expectedIncomeMinor || ''))fail('请重新读取账户余额并核对用户号');
 if(b.amountMinor>0 && b.fundingVerified!==true)fail('增加余额前必须核实实际资金来源');
 return {requestId:b.requestId.toLowerCase(),amountMinor:b.amountMinor,reason:b.reason.trim(),evidence:b.evidence.trim(),externalReference:b.externalReference.trim(),expectedUserCode:b.expectedUserCode,expectedIncomeMinor:b.expectedIncomeMinor,fundingVerified:b.fundingVerified===true};
}
export function refundEligibility(o,recoverable){
 const blockers=[];let shortfall=0;
 if(!o.paid_at)blockers.push('此订单尚未确认付款，请核实付款后取消，不能退款');
 if(!['WAITING_DELIVERY','DELIVERED','COMPLETED'].includes(o.status))blockers.push(o.status==='REFUNDING'?'原退款正在处理，请查询原退款结果，不能再发起':o.status==='REFUNDED'?'此订单已退款':'当前状态请通过投诉处理或原有处理入口操作');
 if(o.buyer_closed_at || o.seller_closed_at)blockers.push('关联账号已注销，须先人工核实收款和追偿方式，不能直接产生不可领取的余额');
 if(o.risk_hold)blockers.push('该订单存在风险冻结，请先完成风险核查');
 if(o.status==='COMPLETED'){shortfall=Math.max(0,Number(o.price)-recoverable);if(shortfall)blockers.push('卖家可追回收益不足，缺口 '+(shortfall/100).toFixed(2)+' 元；可能已提现、使用、冻结或被付款占用，不能重复退款或生成负余额');}
 return {canRefund:blockers.length===0,blockers,shortfallMinor:String(shortfall),recoverableMinor:String(recoverable)};
}
