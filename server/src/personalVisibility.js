import {ledgerDisplay} from './ledgerDisplay.js';
import {pool,transaction} from './db.js';
import {fail,requireId} from './security.js';
export async function hideListings(user,body){
 const id=body.id?requireId(body.id):null;if(!id&&body.all!==true)fail('请选择要删除的下架商品');
 const before=body.before||new Date().toISOString();if(typeof before!=='string'||before.length>40||!Number.isFinite(Date.parse(before))||Date.parse(before)>Date.now()+1000)fail('清理边界无效，请刷新');
 return transaction(async db=>{
  await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id]);
  const result=await db.query(`WITH selected AS (SELECT id FROM goods WHERE seller_id=$1 AND status='off-shelf' AND owner_hidden_at IS NULL AND updated_at<=$3 AND ($2::uuid IS NULL OR id=$2) ORDER BY created_at,id LIMIT 500 FOR UPDATE)
    UPDATE goods SET owner_hidden_at=statement_timestamp() WHERE id IN(SELECT id FROM selected) RETURNING id`,[user.id,id,before]);
  if(id&&!result.rowCount)fail('只能删除本人已下架商品',409);
  return {hidden:result.rowCount,before,more:!id&&result.rowCount===500};
 });
}
export async function ownLedger(user,query){
 const before=query.get('before');if(before&&(!/^[1-9][0-9]{0,18}$/.test(before)||BigInt(before)>9223372036854775807n))fail('流水游标无效');
 const {rows}=await pool.query(`SELECT l.id::text,l.kind,l.spendable_delta::text,l.sale_frozen_delta::text,l.withdrawal_frozen_delta::text,l.withdrawable_delta::text,l.created_at,b.before_values,b.after_values,b.historical,o.payment_channel,o.payment_wechat::text,
 w.status withdrawal_status,w.amount::text withdrawal_amount,w.net::text withdrawal_net,w.fee::text withdrawal_fee,o.id order_id,CASE WHEN o.seller_id=$1 THEN 'seller' ELSE 'buyer' END order_role,o.public_no order_no,w.public_no withdrawal_no FROM ledger l LEFT JOIN ledger_balance_snapshots b ON b.ledger_id=l.id LEFT JOIN orders o ON o.id=l.reference LEFT JOIN withdrawals w ON w.id=l.reference
 WHERE l.user_id=$1 AND l.kind NOT IN ('wechat-order-funded','wechat-order-refunded','wechat-refund-cash-out') AND ($2::bigint IS NULL OR l.id<$2) ORDER BY l.id DESC LIMIT 31`,[user.id,before||null]);
 return {items:rows.slice(0,30).map(r=>({...r,display:ledgerDisplay(r),referenceCode:r.order_no?'MM'+String(r.order_no).padStart(6,'0'):r.withdrawal_no?'W'+String(r.withdrawal_no).padStart(6,'0'):'账户调整'})),nextCursor:rows.length>30?rows[29].id:null};
}
export async function ownLedgerEntry(user,id){
 if(!/^[1-9][0-9]{0,18}$/.test(id)||BigInt(id)>9223372036854775807n)fail('流水编号无效');
 return transaction(async db=>{
  const entry=(await db.query('SELECT * FROM ledger WHERE id=$1 AND user_id=$2',[id,user.id])).rows[0];if(!entry)fail('流水不存在',404);
  const lots=await db.query(`SELECT original_amount::text,remaining::text,unlock_at,held FROM income_lots WHERE user_id=$1 AND source_reference=$2 ORDER BY id LIMIT 101`,[user.id,entry.reference]);
  const allocations=await db.query(`SELECT a.kind,a.amount::text,l.source_kind,l.original_amount::text,o.public_no order_no,target.public_no target_order_no,wd.public_no target_withdrawal_no FROM fund_allocations a JOIN income_lots l ON l.id=a.lot_id LEFT JOIN orders o ON o.id=l.source_reference LEFT JOIN orders target ON target.id=a.reference LEFT JOIN withdrawals wd ON wd.id=a.reference WHERE a.user_id=$1 AND (a.reference=$2 OR l.source_reference=$2) ORDER BY a.id LIMIT 101`,[user.id,entry.reference]);
  const withdrawal=(await db.query('SELECT status,amount::text,fee::text,net::text,created_at,settled_at FROM withdrawals WHERE id=$1 AND user_id=$2',[entry.reference,user.id])).rows[0]||null;
  return {lots:lots.rows.slice(0,100),allocations:allocations.rows.slice(0,100),hasMore:lots.rows.length>100||allocations.rows.length>100,withdrawal};
 },true);
}
