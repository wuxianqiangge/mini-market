// Assessment is read-only. Closing requires a fresh locked review; this module never moves money.
import {transaction} from './db.js';
import {assertWalletIntegrity} from './integrity.js';
import {requireId,fail,hash} from './security.js';
import {validateRestoration,checkClosureVersion} from './accountLifecycle.js';
import {displayCode,ACTIVE} from './workspace.js';
import {balances} from './settlements.js';
import {paymentHolds} from './money.js';

export async function closureReview(userId){requireId(userId);return transaction(db=>assessClosure(db,userId),true);}
async function assessClosure(db,userId){
  const {rows}=await db.query('SELECT u.id,u.public_no,u.nickname,u.phone_verified_at,u.closed_at,u.account_version,w.* FROM users u JOIN wallets w ON w.user_id=u.id WHERE u.id=$1',[userId]);
  const u=rows[0];if(!u)fail('用户不存在',404);
  const counts=await db.query(`SELECT count(*)::text total,count(*) FILTER(WHERE status=ANY($2::text[]))::text active FROM orders WHERE buyer_id=$1 OR seller_id=$1`,[userId,ACTIVE]);
  const orders=await db.query(`SELECT id,public_no,status,price::text,paid_at,buyer_id,dispute_status,risk_hold FROM orders WHERE (buyer_id=$1 OR seller_id=$1) AND status=ANY($2::text[]) ORDER BY created_at,id LIMIT 51`,[userId,ACTIVE]);
  const withdrawals=await db.query(`SELECT count(*)::text count FROM withdrawals WHERE user_id=$1 AND status NOT IN ('paid','rejected')`,[userId]);
  const income=await balances(db,userId),holds=await paymentHolds(db,userId);
  const money=n=>{const v=BigInt(n);return (v/100n)+'.'+String(v%100n).padStart(2,'0');};
  const deadlines=(await db.query('SELECT max(unlock_at) latest FROM income_lots WHERE user_id=$1 AND remaining>0 AND NOT held AND unlock_at>clock_timestamp()',[userId])).rows[0];
  const blockers=[];
  const commissions=await db.query(`SELECT count(*)::int n FROM commissions c LEFT JOIN commission_order_totals t ON t.commission_id=c.id
    WHERE (c.owner_id=$1 OR c.claim_user_id=$1) AND c.claim_user_id IS NOT NULL AND c.status='in_progress' AND coalesce(t.completed_count,0)<c.quantity`,[userId]);
  if(commissions.rows[0].n>0)blockers.push('存在进行中的委托悬赏，请先与对方结束委托或完成关联订单后再注销');
  if(process.env.ACCOUNT_CLOSURE_ENABLED==='false')blockers.push('注销功能正在维护，请稍后重新审查');
  try{await assertWalletIntegrity(db,[userId]);}catch(error){if(error.status===503)blockers.push('积分或业务流水对账异常，必须先核查，不允许注销');else throw error;}
  const refunds=await db.query('SELECT count(*)::text count FROM wechat_refunds r JOIN orders o ON o.id=r.order_id LEFT JOIN wechat_refund_receipts receipt ON receipt.order_id=r.order_id WHERE (o.buyer_id=$1 OR o.seller_id=$1) AND receipt.order_id IS NULL',[userId]);if(BigInt(refunds.rows[0].count)>0n)blockers.push('存在未获渠道成功凭据的微信退款，不能注销');
  if(BigInt(counts.rows[0].active)>0n)blockers.push('存在进行中订单：逐笔查单、履约、退款或争议处理，不能直接注销');
  if(BigInt(withdrawals.rows[0].count)>0n)blockers.push('存在未结束提现：尤其结果未知时，须先核实原打款，不能再退一次');
  if(BigInt(u.spendable)>0n)blockers.push('历史消费积分 '+money(u.spendable)+' 元未清算：请核实原资金来源，不可直接转为可提现收益');
  if(BigInt(u.sale_frozen)>0n)blockers.push('订单冻结 '+money(u.sale_frozen)+' 元：请先处理对应订单');
  if(BigInt(u.withdrawal_frozen)>0n)blockers.push('提现冻结 '+money(u.withdrawal_frozen)+' 元：请先核实提现实际结果');
  if(income.held>0)blockers.push('风险冻结 '+money(income.held)+' 元：请先核查冻结原因，不可直接清零');
  if(holds.consumption+holds.income>0)blockers.push('付款抵扣占用 '+money(holds.consumption+holds.income)+' 元：请核实对应待付款订单并支付或取消');
  if(income.cooling>0)blockers.push('冷静期收入 '+money(income.cooling)+' 元尚未解锁'+(deadlines.latest?'；当前批次最晚于 '+new Date(deadlines.latest).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京时间）解锁':'')+'。请等待解锁后清算，或按对应订单进行售后处理');
  if(income.eligible>0)blockers.push('可提现收益 '+money(income.eligible)+' 元未清算：需审核提现并登记真实到账凭证，不能只修改余额');
  return {userCode:displayCode('U',u.public_no),nickname:u.nickname,totalOrders:counts.rows[0].total,activeOrders:counts.rows[0].active,
   phoneBound:!!u.phone_verified_at,pendingWithdrawals:withdrawals.rows[0].count,
   balancesMinor:{legacyConsumption:String(u.spendable),saleFrozen:String(u.sale_frozen),withdrawalFrozen:String(u.withdrawal_frozen),
    eligible:String(income.eligible),cooling:String(income.cooling),riskHeld:String(income.held),paymentHeld:String(holds.consumption+holds.income)},
   orders:orders.rows.slice(0,50).map(o=>({orderCode:displayCode('MM',o.public_no),role:o.buyer_id===userId?'buyer':'seller',status:o.status,amountMinor:o.price,paid:!!o.paid_at,disputed:o.dispute_status==='open',riskHeld:o.risk_hold})),hasMore:orders.rows.length>50,
   blockers,closed:!!u.closed_at,closedAt:u.closed_at,accountVersion:String(u.account_version),canRestore:!!u.closed_at,canClose:!u.closed_at && blockers.length===0 && ['spendable','sale_frozen','withdrawal_frozen','withdrawable'].every(k=>BigInt(u[k])===0n),assessmentOnly:true,closureImplemented:true,
   message:'核查不会返款。仅当订单和余额已全部处理，且核实本人申请后，才可执行注销；执行时服务器会再次检查。'};
}

export async function closeAccount(userId,body,actor){
 requireId(userId);if(process.env.ACCOUNT_CLOSURE_ENABLED==='false')fail('注销功能正在维护，请稍后重新审查',503);
 if(body.identityVerified!==true || typeof body.reason!=='string' || !body.reason.trim())fail('须核实本人申请，并填写非空核验与注销说明');
 return transaction(async db=>{
  // Match the goods -> users -> wallets order used by trading. No external channel calls are made.
  await db.query('SELECT id FROM goods WHERE seller_id=$1 ORDER BY id FOR UPDATE',[userId]);
  const u=(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];if(!u)fail('用户不存在',404);
  const userCode=displayCode('U',u.public_no);if(body.expectedUserCode!==userCode)fail('确认用户号不一致，请重新核查',409);
  if(checkClosureVersion(body.expectedAccountVersion,String(u.account_version),!!u.closed_at)==='alreadyClosed')return {ok:true,alreadyClosed:true,userCode};
  await db.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE',[userId]);
  await assertWalletIntegrity(db,[userId]);
  const review=await assessClosure(db,userId);if(!review.canClose)fail('仍有未结订单、余额或资金占用，暂不能注销：'+review.blockers.join('；'),409);
  await db.query('UPDATE users SET closed_at=clock_timestamp(),closed_by=$2,closure_reason=$3 WHERE id=$1',[userId,actor,body.reason.trim()]);
  await db.query("UPDATE goods SET status='off-shelf',off_shelf_reason='account-closed',updated_at=now() WHERE seller_id=$1",[userId]);
  await db.query('DELETE FROM sessions WHERE user_id=$1',[userId]);
  await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'account-closed',$2,$3)",[actor,userId,{reason:body.reason.trim(),identityVerified:true,userCode}]);
  return {ok:true,userCode};
 });
}

export async function restoreAccount(userId,body,actor){
 requireId(userId);const b=validateRestoration(body),requestHash=hash(JSON.stringify({userId,actor,...b}));
 return transaction(async db=>{
  // Keep the same goods -> users -> wallets lock order as closure and trading.
  await db.query('SELECT id FROM goods WHERE seller_id=$1 ORDER BY id FOR UPDATE',[userId]);
  const u=(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];if(!u)fail('用户不存在',404);
  const userCode=displayCode('U',u.public_no);
  const previous=(await db.query('SELECT * FROM account_restorations WHERE id=$1',[b.requestId])).rows[0];
  if(previous){
   if(previous.request_hash!==requestHash)fail('此申请编号已用于其他恢复操作',409);
   if(u.closed_at || BigInt(u.account_version)!==BigInt(previous.account_version)+1n)fail('原恢复已登记，但账号状态再次变化，请重新审查',409);
   return {ok:true,alreadyRestored:true,userCode};
  }
  if(userCode!==b.expectedUserCode || !u.closed_at || String(u.account_version)!==b.expectedAccountVersion)fail('账号状态已变化，请重新审查后恢复',409);
  await db.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE',[userId]);await assertWalletIntegrity(db,[userId]);
  // Preserve the exact database timestamp and prior closure details, including microseconds.
  await db.query(`INSERT INTO account_restorations(id,user_id,account_version,closed_at,closed_by,closure_reason,actor,reason,identity_verified,request_hash)
   SELECT $1,id,account_version,closed_at,closed_by,closure_reason,$3,$4,true,$5 FROM users WHERE id=$2`,[b.requestId,userId,actor,b.reason,requestHash]);
  await db.query("SELECT set_config('market.account_restore_id',$1,true),set_config('market.account_restore_actor',$2,true)",[b.requestId,actor]);
  await db.query('UPDATE users SET closed_at=NULL,closed_by=NULL,closure_reason=NULL WHERE id=$1',[userId]);
  // Sessions present before restoration must never become valid again. Goods and restrictions are untouched.
  await db.query('DELETE FROM sessions WHERE user_id=$1',[userId]);
  await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'account-restored',$2,$3)",[actor,userId,{requestId:b.requestId,reason:b.reason,identityVerified:true,userCode,previousAccountVersion:b.expectedAccountVersion}]);
  return {ok:true,userCode};
 });
}
