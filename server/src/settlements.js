import { randomUUID } from 'node:crypto';
import { fail } from './security.js';
// The caller locks the wallet first. All lot mutations share that lock with payments/withdrawals.
export async function income(db,userId,order,days){
  await db.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$3,'sale-completed',$4,$4,clock_timestamp()+$5*interval '1 day')",[randomUUID(),userId,order.id,order.price,days]);
}
export async function balances(db,userId){
  const {rows}=await db.query(`SELECT coalesce(sum(remaining-coalesce(h.amount,0)) FILTER(WHERE NOT held AND unlock_at<=clock_timestamp()),0) trading,
    coalesce(sum(remaining-coalesce(h.amount,0)) FILTER(WHERE NOT held AND unlock_at<=clock_timestamp()),0) eligible,
    coalesce(sum(remaining-coalesce(h.amount,0)) FILTER(WHERE NOT held AND (unlock_at>clock_timestamp() OR unlock_at IS NULL)),0) cooling,
    coalesce(sum(remaining-coalesce(h.amount,0)) FILTER(WHERE held),0) held FROM income_lots l
    LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=l.id) h ON true WHERE l.user_id=$1`,[userId]);
  return {trading:Number(rows[0].trading),eligible:Number(rows[0].eligible),held:Number(rows[0].held),cooling:Number(rows[0].cooling)};
}
const incomePageSize=32;
async function incomeRoots(db,userId,amount,kind,reference,{maxLots=Infinity}={}){
 if(!Number.isSafeInteger(amount)||amount<1)fail('积分金额无效');
 if(maxLots!==Infinity&&(!Number.isSafeInteger(maxLots)||maxLots<1))fail('来源批次数无效');
 const roots=[];let left=amount,cursor;
 while(left>0){
  const pageLimit=Math.min(incomePageSize,maxLots===Infinity?incomePageSize:maxLots-roots.length+1);
  const args=[userId,kind,reference];
  let after='';if(cursor){args.push(cursor.at,cursor.id);after=' AND (l.unlock_at,l.id)>($4::timestamptz,$5::uuid)';}
  args.push(pageLimit);
  const {rows}=await db.query(`SELECT l.*,l.unlock_at::text cursor_unlock_at,l.remaining-coalesce(h.amount,0) free FROM income_lots l
    LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=l.id AND ($2<>'purchase' OR order_id<>$3::uuid)) h ON true
    WHERE l.user_id=$1 AND NOT l.held AND l.remaining>0 AND l.unlock_at<=clock_timestamp() AND l.remaining>coalesce(h.amount,0)`+after+`
    ORDER BY l.unlock_at,l.id LIMIT $`+args.length+' FOR UPDATE OF l',args);
  if(!rows.length)break;
  for(const lot of rows){
   if(BigInt(lot.free)<=0n)continue;
   if(roots.length===maxLots)throw Object.assign(new Error('提现来源批次过多，请降低申请金额后重试'),{status:409,publicCode:'WITHDRAWAL_SOURCE_LIMIT',maxAmountMinor:amount-left});
   const take=Number(BigInt(lot.free)<BigInt(left)?BigInt(lot.free):BigInt(left));
   roots.push({...lot,amount:take});left-=take;if(!left)break;
  }
  if(!left||rows.length<pageLimit)break;
  const last=rows.at(-1);cursor={at:last.cursor_unlock_at,id:last.id};
 }
 if(left)fail(kind==='withdrawal'?'已到期可提现积分不足，冷静期或付款占用积分不可提现':kind==='wechat-reserve'?'已解锁可抵扣收益不足，冷静期内不可抵扣':'已解锁可用积分不足，冷静期、冻结或占用中的积分不可交易',409);
 return roots;
}
export async function allocate(db,userId,amount,kind,reference,options={}){
 if(options.validate!==undefined&&typeof options.validate!=='function')fail('来源核验参数无效');
 const roots=await incomeRoots(db,userId,amount,kind,reference,options);
 // Validation can query the selected full source records before any money or
 // allocation mutation. Pass copies so callbacks cannot change the write set.
 if(options.validate)await options.validate(roots.map(root=>({...root})));
 for(let i=0;i<roots.length;i+=incomePageSize){
  const batch=roots.slice(i,i+incomePageSize),ids=batch.map(l=>l.id),amounts=batch.map(l=>l.amount);
  const changed=await db.query(`UPDATE income_lots l SET remaining=l.remaining-a.amount FROM unnest($1::uuid[],$2::bigint[]) a(id,amount)
    WHERE l.id=a.id AND l.user_id=$3 AND l.remaining>=a.amount RETURNING l.id`,[ids,amounts,userId]);
  if(changed.rowCount!==batch.length)fail('抵扣来源余额异常',503);
  await db.query(`INSERT INTO fund_allocations(user_id,lot_id,kind,reference,amount)
    SELECT $3,a.id,$4,$5,a.amount FROM unnest($1::uuid[],$2::bigint[]) a(id,amount)`,[ids,amounts,userId,kind,reference]);
 }
 return roots;
}
export async function reserveWechatIncome(db,userId,orderId,amount){
 const roots=await incomeRoots(db,userId,amount,'wechat-reserve',orderId);
 for(let i=0;i<roots.length;i+=incomePageSize){const batch=roots.slice(i,i+incomePageSize);
  await db.query(`INSERT INTO wechat_income_holds(order_id,lot_id,user_id,amount)
    SELECT $3,a.id,$4,a.amount FROM unnest($1::uuid[],$2::bigint[]) a(id,amount)`,[batch.map(l=>l.id),batch.map(l=>l.amount),orderId,userId]);
 }
 return roots;
}
export async function consumeWechatIncome(db,userId,orderId,expected){
 const {rows}=await db.query('SELECT h.*,l.held,(l.unlock_at IS NULL OR l.unlock_at>clock_timestamp()) cooling FROM wechat_income_holds h JOIN income_lots l ON l.id=h.lot_id WHERE h.user_id=$1 AND h.order_id=$2 ORDER BY h.lot_id FOR UPDATE OF l',[userId,orderId]);
 if(rows.reduce((sum,h)=>sum+Number(h.amount),0)!==expected)fail('抵扣积分批次异常，暂不结算',503);
 for(const h of rows){const changed=await db.query('UPDATE income_lots SET remaining=remaining-$2 WHERE id=$1 AND remaining>=$2',[h.lot_id,h.amount]);if(!changed.rowCount)fail('抵扣来源余额异常',503);await db.query("INSERT INTO fund_allocations(user_id,lot_id,kind,reference,amount) VALUES($1,$2,'purchase',$3,$4)",[userId,h.lot_id,orderId,h.amount]);}
 return rows.some(h=>h.held || h.cooling);
}
export async function restore(db,userId,reference,kind,expected){
  const {rows}=await db.query('SELECT * FROM fund_allocations WHERE user_id=$1 AND reference=$2 AND kind=$3 ORDER BY id',[userId,reference,kind]);
  if(rows.reduce((sum,item)=>sum+Number(item.amount),0)!==expected)fail('原积分来源分配异常，请联系管理员',503);
  for(const item of rows){await db.query('UPDATE income_lots SET remaining=remaining+$2 WHERE id=$1',[item.lot_id,item.amount]);
    await db.query('INSERT INTO fund_allocations(user_id,lot_id,kind,reference,amount) VALUES($1,$2,$3,$4,$5)',[userId,item.lot_id,`${kind}-restored`,reference,item.amount]);}
}
