import {adminPhoneNumbers} from './phone.js';
import {adminSearchPlan} from './adminSearch.js';
import {displayCode} from './workspace.js';
import { pool, transaction } from './db.js';
import { fail, requireId } from './security.js';
import { timeText,merchantReputations } from './catalog.js';
import { loadImageViews } from './imageViews.js';
import {lockMerchantQuota,assertListingCapacity} from './merchantQuota.js';
import {controls} from './controls.js';
import {cancelGuardView,releaseCancelRestriction} from './adminCancelGuard.js';

export function adminSearch(query) {
  const page=Number(query.get('page') || 0),search=(query.get('search') || '').trim();
  if(!Number.isSafeInteger(page) || page<0 || page>100000 || search.length>100)fail('搜索或分页参数无效');
  return {page,search};
}
function reasonText(body) {
  if(typeof body.reason!=='string' || !body.reason.trim())fail('请填写非空处理理由');
  return body.reason.trim();
}
const walletFields=['spendable','sale_frozen','withdrawal_frozen','withdrawable'];
function userView(row,policy) {
  return {userId:row.id,userCode:displayCode('U',row.public_no),nickname:row.nickname || '',avatarUrl:row.avatar || '',renameCount:row.rename_count || 0,orderSummary:{total:row.order_total || '0',active:row.order_active || '0',complaints:row.order_complaints || '0',bought:row.order_bought || '0',sold:row.order_sold || '0'},productCount:row.product_count || '0',closed:!!row.closed_at,phoneBound:!!row.phone_verified_at,phoneMasked:row.phone_masked || '',createdAtText:timeText(row.created_at),
    closedAtText:row.closed_at?timeText(row.closed_at):'',cancelGuard:cancelGuardView(row.cancel_state,policy),paymentHeldMinor:String(row.payment_held || '0'),
    incomeMinor:{eligible:String(row.eligible || '0'),cooling:String(row.cooling || '0'),held:String(row.held || '0')},
    walletMinor:Object.fromEntries(walletFields.map(key=>[key,String(row[key] || '0')])),restrictions:[...(row.restrictions || []),...(row.risk_reason?[{scope:'risk',reason:row.risk_reason,active:true}]:[])]};
}
export async function adminUsers(query,actor) {
  const {page,search}=adminSearch(query);
  const role=query.get('role') || 'all';if(!['all','buyer','seller'].includes(role))fail('用户查看视角无效');
  const plan=adminSearchPlan(search,{codes:{U:['u.public_no']},ids:['u.id'],text:['u.nickname']},1);
  const {rows}=await pool.query(`WITH selected_users AS MATERIALIZED(SELECT u.* FROM users u WHERE ${plan.sql}
    AND ($3='all' OR ($3='buyer' AND EXISTS(SELECT 1 FROM orders WHERE buyer_id=u.id)) OR ($3='seller' AND (EXISTS(SELECT 1 FROM goods WHERE seller_id=u.id) OR EXISTS(SELECT 1 FROM orders WHERE seller_id=u.id))))
    ORDER BY u.created_at DESC,u.id DESC LIMIT 51 OFFSET $2) SELECT u.id,u.public_no,u.nickname,u.avatar,u.rename_count,u.created_at,u.phone_masked,u.phone_verified_at,u.phone_ciphertext,u.closed_at,(to_jsonb(cs) || jsonb_build_object('state_version',md5(row_to_json(cs)::text))) cancel_state,w.spendable,w.sale_frozen,w.withdrawal_frozen,w.withdrawable,
    (SELECT '关联订单 MM'||lpad(o.public_no::text,6,'0')||'：'||coalesce((SELECT string_agg(note,'；') FROM risk_events WHERE order_id=o.id AND hold),'风险待审核') FROM orders o WHERE (o.buyer_id=u.id OR o.seller_id=u.id) AND o.risk_hold ORDER BY o.created_at LIMIT 1) risk_reason,oc.order_total,oc.order_active,oc.order_complaints,oc.order_bought,oc.order_sold,(SELECT count(*)::text FROM goods WHERE seller_id=u.id) product_count,coalesce(l.eligible,0) eligible,coalesce(l.cooling,0) cooling,coalesce(l.held,0) held,
    (SELECT coalesce(sum(consumption_offset+income_offset),0) FROM active_wechat_offsets WHERE user_id=u.id) payment_held,
    coalesce((SELECT jsonb_agg(jsonb_build_object('scope',r.scope,'reason',r.reason,'active',r.active,'updatedAtText',r.updated_at) ORDER BY r.scope)
      FROM account_restrictions r WHERE r.user_id=u.id AND r.active),'[]'::jsonb) restrictions
    FROM selected_users u LEFT JOIN purchase_cancel_state cs ON cs.user_id=u.id LEFT JOIN LATERAL(SELECT count(*)::text order_total,count(*) FILTER(WHERE buyer_id=u.id)::text order_bought,count(*) FILTER(WHERE seller_id=u.id)::text order_sold,count(*) FILTER(WHERE status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'))::text order_active,count(*) FILTER(WHERE dispute_status='open' AND refund_stage<>'pending_seller')::text order_complaints FROM orders WHERE buyer_id=u.id OR seller_id=u.id) oc ON true LEFT JOIN wallets w ON w.user_id=u.id
    LEFT JOIN LATERAL (SELECT sum(remaining-coalesce(h.amount,0)) FILTER(WHERE NOT held AND unlock_at<=now()) eligible,
      sum(remaining-coalesce(h.amount,0)) FILTER(WHERE NOT held AND (unlock_at>now() OR unlock_at IS NULL)) cooling,
      sum(remaining-coalesce(h.amount,0)) FILTER(WHERE held) held FROM income_lots il LEFT JOIN LATERAL(SELECT sum(amount) amount FROM active_wechat_income_holds WHERE lot_id=il.id) h ON true WHERE il.user_id=u.id) l ON true
    ORDER BY u.created_at DESC,u.id DESC`,[plan.value,page*50,role]);
  const visible=rows.slice(0,50),policy=await controls(pool);
  const [numbers,views,reputations]=await Promise.all([adminPhoneNumbers(visible,actor),loadImageViews(pool,visible.map(row=>row.avatar)),merchantReputations(pool,visible.map(row=>row.id))]);
  return {items:rows.slice(0,50).map(row=>({...userView(row,policy),merchant:reputations.get(row.id),phoneNumber:numbers.get(row.id) || '',avatarThumb:views.get(row.avatar)?.avatarUrl || row.avatar || ''})),page,hasMore:rows.length>50};
}
export async function adminReleaseCancelGuard(userId,body,actor){requireId(userId);return transaction(db=>releaseCancelRestriction(db,userId,body,actor));}
export async function adminLedger(query) {
  const {page}=adminSearch(query);let userId=query.get('userId') || '',reference=query.get('reference') || '';
  if(/^U[0-9]{1,19}$/.test(userId)){if(BigInt(userId.slice(1))>9223372036854775807n)fail('用户编号无效');const result=await pool.query('SELECT id FROM users WHERE public_no=$1::bigint',[userId.slice(1).replace(/^0+/, '') || '0']);if(!result.rowCount)fail('用户编号不存在',404);userId=result.rows[0].id;}
  if(/^(MM|W)[0-9]{1,19}$/.test(reference)){const prefix=reference.startsWith('MM')?'MM':'W',table=prefix==='MM'?'orders':'withdrawals';if(BigInt(reference.slice(prefix.length))>9223372036854775807n)fail('业务编号无效');const result=await pool.query('SELECT id FROM '+table+' WHERE public_no=$1::bigint',[reference.slice(prefix.length).replace(/^0+/, '') || '0']);if(!result.rowCount)fail('业务编号不存在',404);reference=result.rows[0].id;}

  if(userId)requireId(userId);if(reference)requireId(reference);
  if(!userId && !reference)fail('请填写完整用户编号或业务编号');
  const {rows}=await pool.query(`SELECT l.*,u.nickname,u.public_no user_no,o.public_no order_no,w.public_no withdrawal_no FROM ledger l JOIN users u ON u.id=l.user_id
    LEFT JOIN orders o ON o.id=l.reference LEFT JOIN withdrawals w ON w.id=l.reference
    WHERE ($1::uuid IS NULL OR l.user_id=$1::uuid) AND ($2::uuid IS NULL OR l.reference=$2::uuid)
    ORDER BY l.id DESC LIMIT 51 OFFSET $3`,[userId || null,reference || null,page*50]);
  // Null filters avoid casting empty strings as UUIDs.
  return {items:rows.slice(0,50).map(row=>({id:String(row.id),ledgerCode:displayCode('L',row.id),userCode:displayCode('U',row.user_no),referenceCode:displayCode('MM',row.order_no) || displayCode('W',row.withdrawal_no) || (row.reference===row.user_id?displayCode('U',row.user_no):''),userId:row.user_id,nickname:row.nickname || '',kind:row.kind,reference:row.reference,
    deltasMinor:Object.fromEntries(walletFields.map(key=>[key,String(row[key+'_delta'])])),createdAtText:timeText(row.created_at)})),page,hasMore:rows.length>50};
}
export async function adminGoods(query) {
  const {page,search}=adminSearch(query),status=query.get('status') || 'all';
  if(!['all','on-sale','off-shelf'].includes(status))fail('商品状态无效');
  const plan=adminSearchPlan(search,{codes:{G:['g.public_no'],U:['g.seller_id']},references:{U:'users'},ids:['g.id','g.seller_id'],text:['g.name','u.nickname']},2);
  const {rows}=await pool.query(`SELECT g.*,u.nickname,u.public_no seller_no FROM goods g JOIN users u ON u.id=g.seller_id
    WHERE ($1='all' OR g.status=$1) AND ${plan.sql}
    ORDER BY g.created_at DESC,g.id DESC LIMIT 51 OFFSET $3`,[status,plan.value,page*50]);
  const views=await loadImageViews(pool,rows.slice(0,50).map(g=>g.images?.[0]));
  return {items:rows.slice(0,50).map(g=>({id:g.id,goodCode:displayCode('G',g.public_no),sellerCode:displayCode('U',g.seller_no),name:g.name,image:views.get(g.images?.[0])?.listUrl || g.images?.[0] || '',description:g.description,offShelfReason:g.off_shelf_reason || '',sellerId:g.seller_id,nickname:g.nickname || '',priceMinor:String(g.price),stock:g.stock,status:g.status,createdAtText:timeText(g.created_at)})),page,hasMore:rows.length>50};
}
export async function adminUnshelf(id,body,actor) {
  requireId(id);const reason=reasonText(body),status=body.action || 'off-shelf';
  if(!['off-shelf','on-sale'].includes(status))fail('商品操作无效');
  return transaction(async db=>{
    const owner=(await db.query('SELECT seller_id FROM goods WHERE id=$1',[id])).rows[0];
    if(!owner)fail('商品不存在',404);
    await lockMerchantQuota(db,owner.seller_id);
    const {rows}=await db.query('SELECT id,status,stock,seller_id,owner_hidden_at FROM goods WHERE id=$1 FOR UPDATE',[id]);
    if(!rows.length)fail('商品不存在',404);
    if(status==='on-sale' && (await db.query('SELECT closed_at FROM users WHERE id=$1',[rows[0].seller_id])).rows[0]?.closed_at)fail('卖家已注销，不能恢复商品上架',409);
    if(status==='on-sale' && rows[0].owner_hidden_at)fail('该商品已被用户删除，不能恢复上架',409);
    if(status==='on-sale' && rows[0].stock<=0)fail('无库存商品不能上架',409);
    if(status==='on-sale' && rows[0].stock>99)fail('退回库存超过单条99件，须先核对并分条发布，不能直接恢复上架',409);
    if(status==='on-sale')await assertAccountAllowed(db,rows[0].seller_id,'listing');
    await assertListingCapacity(db,rows[0].seller_id,{goodId:id,nextStatus:status,nextStock:rows[0].stock});
    await db.query("UPDATE goods SET status=$2,off_shelf_reason=$3,updated_at=now() WHERE id=$1",[id,status,status==='off-shelf'?'admin-review':'']);
    await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,$2,$3,$4)",[actor,status==='off-shelf'?'goods-unshelf':'goods-restore',id,{reason,fromStatus:rows[0].status,toStatus:status}]);
    return {id,status};
  });
}
export async function adminRestriction(userId,body,actor) {
  requireId(userId);const reason=reasonText(body),scope=body.scope;
  if(!['listing','trading','withdrawal'].includes(scope) || typeof body.active!=='boolean')fail('限制参数无效');
  return transaction(async db=>{
    const {rows}=await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[userId]);
    if(!rows.length)fail('用户不存在',404);
    await db.query(`INSERT INTO account_restrictions(user_id,scope,active,reason,actor) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(user_id,scope) DO UPDATE SET active=EXCLUDED.active,reason=EXCLUDED.reason,actor=EXCLUDED.actor,updated_at=now()`,[userId,scope,body.active,reason,actor]);
    await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'account-restriction',$2,$3)",[actor,userId,{scope,active:body.active,reason}]);
    return {userId,scope,active:body.active};
  });
}
// Use inside each protected transaction. Locking the user serializes restriction updates with new operations.
export async function assertAccountAllowed(db,userId,scope) {
  requireId(userId);if(!['listing','trading','withdrawal'].includes(scope))throw new Error('Unknown restriction scope');
  const account=await db.query('SELECT id,closed_at FROM users WHERE id=$1 FOR NO KEY UPDATE',[userId]);
  if(account.rows[0]?.closed_at)fail('该账号已注销',403);
  const held=await db.query(`SELECT o.public_no FROM orders o WHERE (o.buyer_id=$1 OR o.seller_id=$1) AND o.risk_hold LIMIT 1`,[userId]);
  if(held.rowCount)fail('关联订单 '+displayCode('MM',held.rows[0].public_no)+' 风险待审核，暂时限制上架、购买交易和提现，请联系管理员',403);
  const {rows}=await db.query('SELECT 1 FROM account_restrictions WHERE user_id=$1 AND scope=$2 AND active',[userId,scope]);
  if(rows.length)fail('此账户的该项业务已被限制，请联系管理员',403);
}
