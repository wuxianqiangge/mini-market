import {displayCode} from './workspace.js';
import {adminSearchPlan} from './adminSearch.js';
import { pool, transaction } from './db.js';
import { fail, requireId } from './security.js';
import { withdrawalView, orderView, timeText } from './catalog.js';
import {payoutConfiguration,canResumePayout} from './payoutPolicy.js';
import {controls} from './controls.js';

export async function withdrawalHistory(query) {
  const status = query.get('status') || 'queue';
  if (!['queue','all','pending','processing','unknown','failed','paid','rejected'].includes(status)) fail('提现状态无效');
  const page = Number(query.get('page') || 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000) fail('分页参数无效');
  const from=query.get('from')||'',to=query.get('to')||'';
  for(const value of [from,to])if(value&&(!/^\d{4}-\d{2}-\d{2}$/.test(value)||Number(value.slice(0,4))<2000||!Number.isFinite(Date.parse(value+'T00:00:00Z'))||new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value))fail('请选择有效的申请日期');
  if(from&&to&&from>to)fail('开始日期不能晚于结束日期');
  return transaction(async (db) => {
    let filter = "($1='all' OR ($1='queue' AND w.status IN ('pending','processing','unknown','failed')) OR w.status=$1)";
    const params=[status];
    if(from){params.push(from);filter+=' AND w.created_at>=($'+params.length+"::date::timestamp AT TIME ZONE 'Asia/Shanghai')";}
    if(to){params.push(to);filter+=' AND w.created_at<(($'+params.length+"::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')";}
    const { rows } = await db.query(`SELECT w.*,u.nickname,u.public_no user_no,a.status transfer_state,a.error_code transfer_error,a.created_at transfer_created_at,a.cancel_requested transfer_cancelling,a.resume_requested transfer_resuming,a.send_disabled transfer_disabled,a.lease_until transfer_lease_until,a.transfer_bill_no,a.has_receipt,a.handoff_conflict FROM withdrawals w JOIN users u ON u.id=w.user_id LEFT JOIN LATERAL(SELECT pa.status,pa.error_code,pa.created_at,pa.cancel_requested,pa.resume_requested,pa.send_disabled,pa.lease_until,pa.transfer_bill_no,EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=pa.id AND r.kind='transfer') has_receipt,pa.send_disabled AND EXISTS(SELECT 1 FROM payout_receipts r WHERE r.reference=pa.id AND r.kind='transfer' AND r.state='SUCCESS') handoff_conflict FROM payout_attempts pa WHERE withdrawal_id=w.id ORDER BY attempt_no DESC LIMIT 1) a ON true
      WHERE ${filter} ORDER BY w.created_at ${status === 'queue' ? 'ASC' : 'DESC'},w.id ${status === 'queue' ? 'ASC' : 'DESC'}
      LIMIT 50 OFFSET $${params.length+1}`, [...params,page * 50]);
    const counts = await db.query(`SELECT count(*) total FROM withdrawals w WHERE ${filter}`, params);
    return { items: rows.map(w=>{
      const waiting=w.transfer_state==='unknown'&&w.transfer_error==='NOT_ENOUGH'&&!w.transfer_resuming&&!w.transfer_cancelling;
      const handoff=waiting&&!w.transfer_disabled&&!w.transfer_bill_no&&!w.has_receipt&&(!w.transfer_lease_until||new Date(w.transfer_lease_until)<=new Date());
      let actions;
      if(w.payout_channel==='wechat'&&['processing','unknown'].includes(w.status))actions=['query',...(!w.transfer_cancelling&&!w.transfer_resuming&&canResumePayout({status:w.transfer_state,error_code:w.transfer_error,created_at:w.transfer_created_at})?['resume']:[]),...(handoff?['switch-manual','reject']:[]),...(!w.transfer_cancelling&&w.transfer_state==='queued'?['cancel']:[])];
      else if(w.payout_channel==='wechat'&&['pending','failed'].includes(w.status))actions=w.status==='pending'?['approve','switch-manual','reject']:['retry','switch-manual','reject'];
      return {...withdrawalView(w),payoutWaitingAction:w.payout_channel==='wechat'&&waiting,payoutWechatDisabled:!!w.transfer_disabled,payoutConflict:!!w.handoff_conflict,...(actions?{payoutActions:actions}:{}),userId:w.user_id,userCode:displayCode('U',w.user_no),nickname:w.nickname};
    }),
      total: Number(counts.rows[0].total), page,dateRange:{from,to},payoutEnabled:payoutConfiguration().enabled,payoutAutomatic:(await controls(db)).payout_auto_enabled!==false };
  }, true);
}
export async function withdrawalAudit(id) {
  requireId(id);
  const { rows } = await pool.query('SELECT actor,action,note,from_state,to_state,evidence,created_at FROM admin_audit WHERE withdrawal_id=$1 ORDER BY id', [id]);
  return rows.map((row) => ({ actor: row.actor, action: row.action, note: row.note,fromState:row.from_state,toState:row.to_state,evidence:row.evidence, createdAtText: timeText(row.created_at) }));
}
export async function adminOrders(query) {
  const status=query.get('status') || 'all';
  const scope=query.get('scope') || 'all';if(!['all','complaints'].includes(scope))fail('订单范围无效');
  const userId=query.get('userId') || null;if(userId)requireId(userId);
  const page=Number(query.get('page') || 0);
  if (!['all','DISPUTED','PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','COMPLETED','CANCELLED','REFUNDING','REFUNDED'].includes(status) || !Number.isSafeInteger(page) || page<0 || page>100000) fail('订单筛选参数无效');
  const search=(query.get('search') || '').trim();
  if(search.length>100)fail('搜索内容最多100字');
  const plan=adminSearchPlan(search,{codes:{MM:['o.public_no'],U:['o.buyer_id','o.seller_id']},references:{U:'users'},ids:['o.id','o.buyer_id','o.seller_id'],text:['b.nickname','s.nickname']},3);
  const {rows}=await pool.query(`SELECT o.*,b.nickname buyer_nickname,s.nickname seller_nickname,b.public_no buyer_no,s.public_no seller_no,
 (SELECT jsonb_build_object('before',b.before_values->>3,'after',b.after_values->>3) FROM ledger l JOIN ledger_balance_snapshots b ON b.ledger_id=l.id WHERE l.user_id=o.seller_id AND l.reference=o.id AND l.kind='sale-completed') seller_income_change
 FROM orders o
    JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id
    WHERE ($4='all' OR (o.dispute_status<>'none' AND o.refund_stage<>'pending_seller')) AND ($5::uuid IS NULL OR o.buyer_id=$5 OR o.seller_id=$5) AND ($1='all' OR o.status=$1) AND ${plan.sql}
    ORDER BY o.created_at DESC,o.id DESC LIMIT 51 OFFSET $2`,[status,page*50,plan.value,scope,userId]);
  return {items:rows.slice(0,50).map(o=>({...orderView(o,o.buyer_id),buyerCode:'U'+String(o.buyer_no).padStart(6,'0'),sellerCode:'U'+String(o.seller_no).padStart(6,'0'),buyerNickname:o.buyer_nickname || '',sellerNickname:o.seller_nickname || '',sellerIncomeChange:o.seller_income_change})),hasMore:rows.length>50,page};
}
export async function orderAudit(id) {
  requireId(id);
  const {rows}=await pool.query(`SELECT e.actor,e.action,e.note,e.from_state,e.to_state,e.created_at,u.nickname actor_nickname,u.public_no actor_no FROM order_events e LEFT JOIN users u ON u.id=CASE WHEN e.actor ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN e.actor::uuid END WHERE e.order_id=$1 ORDER BY e.id`,[id]);
  return rows.map(row=>({...row,displayNote:row.action==='wechat-paid'?'微信付款已确认，计入本订单；如有余额抵扣，按下单时锁定的来源扣除':row.action==='wechat-refund-completed'?'微信已确认本订单原路退款成功':row.note,actorLabel:row.actor_no?((row.actor_nickname || '用户')+' · '+displayCode('U',row.actor_no)):row.actor==='system'?'系统自动处理':row.actor==='server-admin'||row.actor?.startsWith('admin:')?'后台管理员':'内部任务',createdAtText:timeText(row.created_at)}));
}
export async function orderPaymentAudit(id){
 requireId(id);
 return transaction(async db=>{
  const result=await db.query(`SELECT o.status,o.payment_channel,o.price::text amount,p.out_trade_no,
   p.amount::text cash_amount,p.consumption_offset::text consumption_offset,p.income_offset::text income_offset,p.created_at,p.next_check_at,paid.transaction_id,paid.success_at paid_at,
   r.out_refund_no,refunded.refund_id,refunded.success_at refunded_at
   FROM orders o LEFT JOIN wechat_payments p ON p.order_id=o.id
   LEFT JOIN wechat_payment_receipts paid ON paid.order_id=o.id
   LEFT JOIN wechat_refunds r ON r.order_id=o.id
   LEFT JOIN wechat_refund_receipts refunded ON refunded.order_id=o.id WHERE o.id=$1`,[id]);
  if(!result.rows.length)fail('订单不存在',404);
  return result.rows[0];
 },true);
}

export async function platformAudit(query){
  const page=Number(query.get('page') || 0);
  if(!Number.isSafeInteger(page) || page<0 || page>100000)fail('日志分页参数无效');
  const {rows}=await pool.query(`WITH a AS MATERIALIZED(SELECT *,CASE WHEN reference ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN reference::uuid END ref_id FROM platform_audit ORDER BY id DESC LIMIT 51 OFFSET $1) SELECT a.*,u.public_no user_no,g.public_no good_no,o.public_no order_no,w.public_no withdrawal_no FROM a LEFT JOIN users u ON u.id=a.ref_id LEFT JOIN goods g ON g.id=a.ref_id LEFT JOIN orders o ON o.id=a.ref_id LEFT JOIN withdrawals w ON w.id=a.ref_id ORDER BY a.id DESC`,[page*50]);
  return {items:rows.slice(0,50).map(row=>({...row,referenceCode:displayCode('U',row.user_no)||displayCode('G',row.good_no)||displayCode('MM',row.order_no)||displayCode('W',row.withdrawal_no),id:String(row.id),createdAtText:timeText(row.created_at)})),page,hasMore:rows.length>50};
}
export async function loginAudit(query){
  const page=Number(query.get('page') || 0);
  if(!Number.isSafeInteger(page) || page<0 || page>100000)fail('日志分页参数无效');
  const {rows}=await pool.query('SELECT id,success,created_at FROM admin_login_attempts ORDER BY id DESC LIMIT 51 OFFSET $1',[page*50]);
  return {items:rows.slice(0,50).map(row=>({id:String(row.id),success:row.success,createdAtText:timeText(row.created_at)})),page,hasMore:rows.length>50};
}
