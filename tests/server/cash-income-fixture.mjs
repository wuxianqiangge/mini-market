import mockIdentity from '../offline-identity.cjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export function createCashIncomeFixture({pool,transaction,person,reserve,ship,receipt,cancel,proof={}}){
// Withdrawal success fixtures need actual cash-backed sale income. Only the
// transport is mocked: checkout/payment validation, receipts, ledger, delivery,
// settlement and source allocation all run through their production functions.
return async function cashIncome(seller,amount){
 const {setWechatProviderForTests,prepayWechat,syncWechat}=await import('../../server/src/wechatOrders.js');
 const {configuredWechatClient}=await import('../../server/src/wechatPay.js');
 const previous=Object.fromEntries(['WECHAT_PAY_ENABLED','WECHAT_PAY_PRODUCT_CONFIRMED','WECHAT_APP_ID','WECHAT_PAY_MCH_ID'].map(k=>[k,process.env[k]]));
 Object.assign(process.env,{WECHAT_PAY_ENABLED:'true',WECHAT_PAY_PRODUCT_CONFIRMED:'true',WECHAT_APP_ID:mockIdentity.appId,WECHAT_PAY_MCH_ID:mockIdentity.merchant});
 const states=new Map(),created=[];
 const transport={
  identity:Object.freeze({appId:process.env.WECHAT_APP_ID,merchantId:process.env.WECHAT_PAY_MCH_ID}),
  prepay:async({outTradeNo,amount:cash})=>{const p=(await pool.query('SELECT * FROM wechat_payments WHERE out_trade_no=$1',[outTradeNo])).rows[0];assert.equal(cash,Number(p.amount));states.set(outTradeNo,{appid:p.appid,mchid:p.mchid,out_trade_no:outTradeNo,trade_type:'JSAPI',trade_state:'NOTPAY',payer:{openid:p.payer_openid},amount:{total:cash,currency:'CNY'},transaction_id:'4200'+BigInt('0x'+randomUUID().replaceAll('-','')).toString(),success_time:new Date().toISOString()});return {prepay_id:'cash_income_'+outTradeNo};},
  paymentParameters:id=>({package:'prepay_id='+id}),
  queryOrder:async no=>{if(!states.has(no))throw Object.assign(Error('mock order missing'),{channelCode:'ORDER_NOT_EXIST'});return states.get(no);},
  closeOrder:async no=>{states.get(no).trade_state='CLOSED';return {};},
 };
 setWechatProviderForTests(()=>transport);
 try{
  // Different mature buyers keep this helper within the real per-trade policy
  // and avoid unrelated same-pair risk signals when funding a larger fixture.
  let left=amount;while(left>0){const price=Math.min(left,30000),buyer=await person(),id=await reserve(buyer,seller,price);created.push({id,buyer});
   await prepayWechat(buyer,id);const p=(await pool.query('SELECT * FROM wechat_payments WHERE order_id=$1',[id])).rows[0];states.get(p.out_trade_no).trade_state='SUCCESS';
   assert.equal((await syncWechat(buyer,id)).ok,true);await ship(seller,id,proof);await receipt(buyer,id);left-=price;
  }
  const ids=created.map(o=>o.id),evidence=(await pool.query(`SELECT count(*)::int n,coalesce(sum(r.amount),0)::text amount FROM orders o JOIN wechat_payment_receipts r ON r.order_id=o.id WHERE o.id=ANY($1::uuid[]) AND o.status='COMPLETED' AND r.amount=o.price`,[ids])).rows[0];
  assert.equal(evidence.n,ids.length);assert.equal(evidence.amount,String(amount));
  const lots=(await pool.query('SELECT remaining::text,unlock_at FROM income_lots WHERE user_id=$1 AND source_reference=ANY($2::uuid[])',[seller.id,ids])).rows;
  assert.equal(lots.reduce((n,l)=>n+Number(l.remaining),0),amount);
  const coolingDays=(await pool.query('SELECT settings FROM platform_controls WHERE id=1')).rows[0].settings.cooling_days;
  if(coolingDays>0)assert.ok(lots.every(l=>new Date(l.unlock_at)>new Date()),'sale income begins inside the configured cooling period');
  else assert.ok(lots.every(l=>new Date(l.unlock_at)<=new Date()),'zero cooling creates immediately available sale income');
  // As in the existing maturity tests, only advance these newly created lots'
  // clock in the isolated database; never forge a receipt, allocation or ledger.
  if(coolingDays>0)await transaction(async db=>{await db.query('SET LOCAL session_replication_role=replica');await db.query("UPDATE income_lots SET unlock_at=clock_timestamp()-interval '1 day' WHERE user_id=$1 AND source_reference=ANY($2::uuid[])",[seller.id,ids]);});
  return ids;
 }finally{
  try{for(const {id,buyer} of created)if((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status==='PENDING_PAYMENT'){const p=(await pool.query('SELECT out_trade_no FROM wechat_payments WHERE order_id=$1',[id])).rows[0];if(p&&states.has(p.out_trade_no))states.get(p.out_trade_no).trade_state='CLOSED';await cancel(buyer,id);}}
  finally{for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;setWechatProviderForTests(()=>configuredWechatClient());}
 }
}

}
