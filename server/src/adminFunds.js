import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {fail,requireId,hash} from './security.js';
import {entry,lockWallets} from './money.js';
import {assertWalletIntegrity} from './integrity.js';
import {controls} from './controls.js';
import {displayCode} from './workspace.js';
import {validateCorrection,refundEligibility} from './adminFundsPolicy.js';
import {lockOrder,notifyOrder} from './orderAccess.js';
import {transition} from './orderStateMachine.js';

async function account(db,id,{lock=false}={}){
 const {rows}=await db.query('SELECT id,public_no,nickname,closed_at FROM users WHERE id=$1'+(lock?' FOR NO KEY UPDATE':''),[id]);
 if(!rows[0])fail('用户不存在',404);return rows[0];
}
async function sources(db,id,lock=false){
 return (await db.query(`SELECT l.*,coalesce(h.amount,0)::text payment_held,a.active admin_held,a.reason hold_reason,o.public_no order_no FROM income_lots l
 LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=l.id) h ON true
 LEFT JOIN admin_income_holds a ON a.lot_id=l.id LEFT JOIN orders o ON o.id=l.source_reference
 WHERE l.user_id=$1 AND l.remaining>0 ORDER BY l.unlock_at NULLS LAST,l.id${lock?' FOR UPDATE OF l':''}`,[id])).rows;
}
const freeIncome=rows=>rows.reduce((sum,l)=>sum+(l.held?0:Number(l.remaining)-Number(l.payment_held)),0);
async function consumeSources(db,id,amount,kind,reference,rows){
 let left=amount;
 for(const l of rows){if(l.held)continue;const take=Math.min(left,Number(l.remaining)-Number(l.payment_held));if(take<=0)continue;
  await db.query('UPDATE income_lots SET remaining=remaining-$2 WHERE id=$1',[l.id,take]);
  await db.query('INSERT INTO fund_allocations(user_id,lot_id,kind,reference,amount) VALUES($1,$2,$3,$4,$5)',[id,l.id,kind,reference,take]);left-=take;if(!left)break;
 }if(left)fail('可处理收益不足，冻结和付款占用金额不能扣减',409);
}
export async function accountFunds(userId){
 requireId(userId);return transaction(async db=>{
  const u=await account(db,userId),wallet=(await db.query('SELECT * FROM wallets WHERE user_id=$1',[userId])).rows[0],lots=await sources(db,userId);
  const corrections=(await db.query('SELECT public_no,amount::text,reason,evidence,external_reference,created_at FROM admin_corrections WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20',[userId])).rows;
  return {userCode:displayCode('U',u.public_no),nickname:u.nickname,closed:!!u.closed_at,incomeMinor:String(wallet.withdrawable),freeMinor:String(freeIncome(lots)),
   lots:lots.map(l=>({id:l.id,source:displayCode('MM',l.order_no)||'账务核验来源',remainingMinor:String(l.remaining),held:!!l.held,paymentHeldMinor:String(l.payment_held),adminHeld:!!l.admin_held,holdReason:l.hold_reason || '',unlockAt:l.unlock_at,cooling:!l.unlock_at || new Date(l.unlock_at)>new Date()})),
   corrections:corrections.map(r=>({...r,code:displayCode('F',r.public_no)}))};
 },true);
}
export async function correctFunds(userId,body,actor){
 requireId(userId);const b=validateCorrection(body),requestHash=hash(JSON.stringify({userId,actor,...b}));
 return transaction(async db=>{
  const u=await account(db,userId,{lock:true});
  const previous=(await db.query('SELECT * FROM admin_corrections WHERE id=$1',[b.requestId])).rows[0];
  if(previous){if(previous.request_hash!==requestHash)fail('此申请编号已用于不同调整，请核对原申请',409);return {ok:true,alreadyApplied:true,code:displayCode('F',previous.public_no),beforeMinor:String(previous.before_income),afterMinor:String(previous.after_income)};}
  if(u.closed_at)fail('已注销账号不能调整余额',409);
  if(displayCode('U',u.public_no)!==b.expectedUserCode)fail('用户号不一致，请重新核查',409);
  await lockWallets(db,[userId]);await assertWalletIntegrity(db,[userId]);
  const wallet=(await db.query('SELECT withdrawable FROM wallets WHERE user_id=$1',[userId])).rows[0];
  if(String(wallet.withdrawable)!==b.expectedIncomeMinor)fail('账户余额已变化，请重新读取后确认',409);
  if((await db.query('SELECT 1 FROM admin_corrections WHERE external_reference=$1',[b.externalReference])).rowCount)fail('该凭据编号已登记，不能重复调整',409);
  const lots=await sources(db,userId,true);
  if(b.amountMinor<0 && freeIncome(lots)<-b.amountMinor)fail('可扣减收益不足，不能扣除风险冻结或订单抵扣占用，不能产生负余额',409);
  const before=BigInt(wallet.withdrawable),after=before+BigInt(b.amountMinor);
  const inserted=(await db.query(`INSERT INTO admin_corrections(id,user_id,amount,actor,reason,evidence,external_reference,request_hash,before_income,after_income)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING public_no`,[b.requestId,userId,b.amountMinor,actor,b.reason,b.evidence,b.externalReference,requestHash,String(before),String(after)])).rows[0];
  if(b.amountMinor>0){const c=await controls(db);await db.query("INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at) VALUES($1,$2,$3,'admin-credit',$4,$4,clock_timestamp()+$5*interval '1 day')",[randomUUID(),userId,b.requestId,b.amountMinor,c.cooling_days]);}
  else await consumeSources(db,userId,-b.amountMinor,'admin-correction',b.requestId,lots);
  await entry(db,userId,'admin-correction',b.requestId,[0,0,0,b.amountMinor]);await assertWalletIntegrity(db,[userId]);
  await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'admin-funds-corrected',$2,$3)",[actor,userId,{...b,beforeMinor:String(before),afterMinor:String(after),code:displayCode('F',inserted.public_no)}]);
  return {ok:true,code:displayCode('F',inserted.public_no),beforeMinor:String(before),afterMinor:String(after)};
 });
}
export async function setIncomeHold(userId,lotId,body,actor){
 requireId(userId);requireId(lotId);if(typeof body.held!=='boolean' || typeof body.expectedHeld!=='boolean' || typeof body.reason!=='string' || !body.reason.trim())fail('请填写非空原因并重新核查批次');
 return transaction(async db=>{
  const u=await account(db,userId,{lock:true});if(u.closed_at)fail('账号已注销',409);if(body.expectedUserCode!==displayCode('U',u.public_no))fail('用户号不一致',409);
  await lockWallets(db,[userId]);await assertWalletIntegrity(db,[userId]);
  const lot=(await sources(db,userId,true)).find(l=>l.id===lotId);if(!lot)fail('此收益批次已使用完或不存在',409);
  if(lot.held!==body.expectedHeld)fail('冻结状态已变化，请重新读取',409);
  if(body.held===lot.held)return {ok:true,alreadyApplied:true};
  if(Number(lot.payment_held)>0)fail('该批次有已锁定的付款抵扣，请先处理对应订单',409);
  if(!body.held && (!lot.admin_held || (await db.query('SELECT 1 FROM orders WHERE id=$1 AND risk_hold',[lot.source_reference])).rowCount))fail('这不是管理员账户冻结，须先通过风险审核处理',409);
  await db.query('UPDATE income_lots SET held=$2 WHERE id=$1',[lotId,body.held]);
  await db.query('INSERT INTO admin_income_holds(lot_id,active,reason,actor) VALUES($1,$2,$3,$4) ON CONFLICT(lot_id) DO UPDATE SET active=EXCLUDED.active,reason=EXCLUDED.reason,actor=EXCLUDED.actor,updated_at=clock_timestamp()',[lotId,body.held,body.reason.trim(),actor]);
  await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'admin-income-hold',$2,$3)",[actor,userId,{lotId,held:body.held,amountMinor:String(lot.remaining),reason:body.reason.trim()}]);return {ok:true};
 });
}
async function refundView(db,o){
 const users=(await db.query('SELECT id,closed_at FROM users WHERE id=ANY($1::uuid[])',[[o.buyer_id,o.seller_id]])).rows;
 const closed={buyer_closed_at:users.find(u=>u.id===o.buyer_id)?.closed_at,seller_closed_at:users.find(u=>u.id===o.seller_id)?.closed_at};
 return {...refundEligibility({...o,...closed},freeIncome(await sources(db,o.seller_id))),orderCode:displayCode('MM',o.public_no),status:o.status,amountMinor:String(o.price),revision:o.dispute_revision,completedSale:o.status==='COMPLETED',message:'原支付来源退回；此操作不是手工转账，渠道确认成功前不标记已退款。'};
}
export async function adminRefundReview(orderId){requireId(orderId);return transaction(async db=>{const o=(await db.query('SELECT * FROM orders WHERE id=$1',[orderId])).rows[0];if(!o)fail('订单不存在',404);return refundView(db,o);},true);}
export async function initiateAdminRefund(orderId,body,actor){
 requireId(orderId);if(typeof body.reason!=='string' || !body.reason.trim())fail('请填写非空核查依据和退款原因');
 return transaction(async db=>{
  const o=await lockOrder(db,orderId,{quota:true}),a={id:actor,role:'admin'};
  const existing=(await db.query('SELECT * FROM admin_refunds WHERE order_id=$1',[orderId])).rows[0];
  if(existing){if(existing.actor!==actor || existing.reason!==body.reason.trim())fail('该订单已登记平台退款，请查询原处理结果',409);return {ok:true,alreadyApplied:true,status:o.status};}
  if(body.expectedOrderCode!==displayCode('MM',o.public_no) || body.expectedStatus!==o.status || body.disputeRevision!==o.dispute_revision)fail('订单状态或确认编号已变化，请重新审查',409);
  await db.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[[o.buyer_id,o.seller_id]]);
  await lockWallets(db,[o.buyer_id,o.seller_id]);await assertWalletIntegrity(db,[o.buyer_id,o.seller_id]);
  const review=await refundView(db,o);if(!review.canRefund)fail(review.blockers.join('；'),409);
  await db.query('INSERT INTO admin_refunds(order_id,actor,reason,prior_status,amount) VALUES($1,$2,$3,$4,$5)',[orderId,actor,body.reason.trim(),o.status,o.price]);
  if(o.status==='COMPLETED'){
   await consumeSources(db,o.seller_id,Number(o.price),'sale-settlement-reversed',o.id,await sources(db,o.seller_id,true));
   await entry(db,o.seller_id,'sale-settlement-reversed',o.id,[0,Number(o.price),0,-Number(o.price)]);
  }
  await transition(db,o,'DISPUTED',a,'admin-refund-open',body.reason.trim(),{dispute_status:'open',dispute_from_status:o.status,dispute_kind:'admin-refund',dispute_reason:body.reason.trim(),dispute_at:o.server_now,dispute_revision:o.dispute_revision+1,refund_stage:'platform_review'});
  await transition(db,o,'REFUNDING',a,'admin-refund-approved',body.reason.trim(),{refund_stage:'approved'});
  await notifyOrder(db,o,'refunding','平台已核查并发起退款，正在按原支付来源处理');
  await assertWalletIntegrity(db,[o.buyer_id,o.seller_id]);
  await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'admin-refund-initiated',$2,$3)",[actor,orderId,{reason:body.reason.trim(),amountMinor:String(o.price),orderCode:displayCode('MM',o.public_no)}]);
  return {ok:true,status:'REFUNDING'};
 });
}
