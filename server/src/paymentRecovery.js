const fail=message=>{throw Object.assign(Error(message),{status:503});};
export function assertPaymentClient(payment,client){
 if(!client?.identity?.appId||!client?.identity?.merchantId||client.identity.appId!==payment.appid||client.identity.merchantId!==payment.mchid)fail('支付渠道身份与原订单不一致，请恢复原商户配置后核查');
}
// Returns closure evidence, or null when payment won the race. Never returns a prepay_id.
export async function reconcilePaymentClosure({payment:p,order,getClient,query}){
 if(order.paid_at)return null;
 const count=BigInt(p.dispatch_count??-1);
 if(count===0n){if(p.prepay_id)fail('支付发送记录不一致，保留订单等待核查');return 'NEVER_SUBMITTED';}
 const client=await getClient();assertPaymentClient(p,client);
 let state=await query();if(order.paid_at||state.trade_state==='SUCCESS')return null;
 if(state.trade_state==='CLOSED')return 'REMOTE_CLOSED';
 if(state.trade_state==='NOT_CREATED'&&count===1n&&p.prepay_rejected)return 'FIRST_REJECTED_NOT_CREATED';
 let recovered=false;
 if(state.trade_state==='NOT_CREATED'){
  // Establish a closeable order under the original immutable merchant number.
  // No payment parameters leave this function; creating an unpaid JSAPI order does not debit a user.
  try{await client.prepay({outTradeNo:p.out_trade_no,openid:p.payer_openid,amount:Number(p.amount),expiresAt:order.payment_expires_at});recovered=true;}
  catch(error){state=await query();if(order.paid_at||state.trade_state==='SUCCESS')return null;if(state.trade_state==='CLOSED')return 'REMOTE_CLOSED';if(!['NOTPAY','USERPAYING','PAYERROR'].includes(state.trade_state))throw error;recovered=true;}
 }else if(!['NOTPAY','USERPAYING','PAYERROR'].includes(state.trade_state))fail('微信付款状态需要人工核查，暂不释放订单');
 try{await client.closeOrder(p.out_trade_no);}
 catch(error){const checked=await query();if(order.paid_at||checked.trade_state==='SUCCESS')return null;if(checked.trade_state==='CLOSED')return 'REMOTE_CLOSED';throw error;}
 return recovered?'RECOVERED_REMOTE_CLOSED':'REMOTE_CLOSED';
}
