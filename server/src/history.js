import { loadImageViews } from './imageViews.js';
import { pool } from './db.js';
import { fail, uuid } from './security.js';
import { goodView, orderView, withdrawalView } from './catalog.js';
import {siteSetting} from './siteSettings.js';

function cursor(query) {
  const value = query.get('cursor');
  if (!value) return [null, null];
  if (value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) fail('分页参数无效');
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (typeof decoded.at !== 'string' || decoded.at.length > 64 || !Number.isFinite(Date.parse(decoded.at)) || !uuid(decoded.id)) fail('分页参数无效');
    return [decoded.at, decoded.id];
  } catch { fail('分页参数无效'); }
}
function result(rows, view) {
  const visible = rows.slice(0, 50);
  const last = visible.at(-1);
  return { serverTime:Date.now(), items: visible.map(view), nextCursor: rows.length > 50 ? Buffer.from(JSON.stringify({ at: last.cursor_at, id: last.id })).toString('base64url') : null };
}
export async function myListings(user, query) {
  const status = query.get('status') || 'on-sale';
  if (!['on-sale', 'off-shelf'].includes(status)) fail('出售状态无效');
  const [at, id] = cursor(query);
  const { rows } = await pool.query(`SELECT g.*,g.created_at::text cursor_at,u.nickname,u.avatar
    FROM goods g JOIN users u ON u.id=g.seller_id WHERE g.seller_id=$1 AND g.status=$2 AND g.owner_hidden_at IS NULL
    AND ($3::timestamptz IS NULL OR (g.created_at,g.id)<($3::timestamptz,$4::uuid))
    ORDER BY g.created_at DESC,g.id DESC LIMIT 51`, [user.id, status, at, id]);
  const config=(await siteSetting('merchant_notifications')).settings;
  const quotas=new Map((await pool.query('SELECT good_id,granted,used FROM merchant_product_reminders WHERE good_id=ANY($1::uuid[]) AND user_id=$2 AND template_id=$3',[rows.slice(0,50).map(g=>g.id),user.id,config.templates.order.id])).rows.map(r=>[r.good_id,r]));
  const views=await loadImageViews(pool,rows.flatMap(g=>[g.images[0],g.avatar]));return result(rows,g=>{const q=quotas.get(g.id),remaining=q?Math.max(0,q.granted-q.used):0;return {...goodView(g,views),noticeGranted:q?.granted||0,noticeRemaining:remaining,noticeMissing:Math.max(0,g.stock-remaining)};});
}
export async function myOrders(user, query) {
  let role = query.get('role') || 'buyer';
  let status = query.get('status') || 'all';
  if (!['buyer','seller'].includes(role) || !['all','PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','COMPLETED','CANCELLED','REFUNDED','DISPUTED','REFUNDING'].includes(status)) fail('订单筛选无效');
  if(query.has('ids')){
    const ids=query.get('ids').split(',');if(!ids.length||ids.length>50||ids.some(id=>!uuid(id)))fail('订单刷新参数无效');
    const {rows}=await pool.query(`SELECT o.*,(SELECT closed_at FROM users WHERE id=o.buyer_id) buyer_closed_at,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at FROM orders o WHERE o.id=ANY($1::uuid[]) AND o.${role==='seller'?'seller_id':'buyer_id'}=$2 AND (($3='all' AND o.status<>'CANCELLED') OR o.status=$3) AND (${role==='seller'?"o.status<>'CANCELLED'":'true'}) AND NOT EXISTS(SELECT 1 FROM order_hidden h WHERE h.order_id=o.id AND h.user_id=$2)`,[ids,user.id,status]);
    const views=await loadImageViews(pool,rows.map(o=>o.snapshot.image));return {items:rows.map(o=>orderView(o,user.id,views))};
  }
  const focus=query.get('focus');
  if(focus){
    if(!uuid(focus))fail('订单编号无效');const target=(await pool.query("SELECT id,buyer_id,seller_id,status,created_at::text at FROM orders WHERE id=$1 AND (buyer_id=$2 OR seller_id=$2) AND NOT EXISTS(SELECT 1 FROM order_hidden WHERE order_id=$1 AND user_id=$2)",[focus,user.id])).rows[0];
    if(!target||target.seller_id===user.id&&target.status==='CANCELLED')fail('订单不在当前列表中',404);role=target.seller_id===user.id?'seller':'buyer';status=target.status==='CANCELLED'?'CANCELLED':'all';
    const owner=role==='buyer'?'buyer_id':'seller_id',filter=status==='CANCELLED'?"o.status='CANCELLED'":"o.status<>'CANCELLED'";
    const read=(operator,sort)=>pool.query(`SELECT o.*,(SELECT closed_at FROM users WHERE id=o.buyer_id) buyer_closed_at,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at,o.created_at::text cursor_at FROM orders o WHERE o.${owner}=$1 AND ${filter} AND NOT EXISTS(SELECT 1 FROM order_hidden h WHERE h.order_id=o.id AND h.user_id=$1) AND (o.created_at,o.id)${operator}($2::timestamptz,$3::uuid) ORDER BY o.created_at ${sort},o.id ${sort} LIMIT 26`,[user.id,target.at,target.id]);
    const [newer,older]=await Promise.all([read('>','ASC'),read('<=','DESC')]);const rows=[...newer.rows.slice(0,25).reverse(),...older.rows.slice(0,25)],views=await loadImageViews(pool,rows.map(o=>o.snapshot.image));const encode=r=>Buffer.from(JSON.stringify({at:r.cursor_at,id:r.id})).toString('base64url');return {role,status,items:rows.map(o=>orderView(o,user.id,views)),nextCursor:older.rows.length>25?encode(rows.at(-1)):null,previousCursor:newer.rows.length>25?encode(rows[0]):null};
  }
  const [at, id] = cursor(query);
  const newer=query.get('direction')==='newer';
  const { rows } = await pool.query(`SELECT o.*,(SELECT closed_at FROM users WHERE id=o.buyer_id) buyer_closed_at,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at,o.created_at::text cursor_at FROM orders o
    WHERE (${role === 'buyer' ? 'o.buyer_id' : 'o.seller_id'}=$1)
    AND (${role === 'seller' ? "o.status<>'CANCELLED'" : 'true'})
    AND (($2='all' AND o.status<>'CANCELLED') OR o.status=$2)
    AND NOT EXISTS(SELECT 1 FROM order_hidden h WHERE h.order_id=o.id AND h.user_id=$1)
    AND ($3::timestamptz IS NULL OR (o.created_at,o.id)${newer?'>':'<'}($3::timestamptz,$4::uuid))
    ORDER BY o.created_at ${newer?'ASC':'DESC'},o.id ${newer?'ASC':'DESC'} LIMIT 51`, [user.id, status, at, id]);
  const views=await loadImageViews(pool,rows.slice(0,50).map(o=>o.snapshot.image));
  if(newer){const shown=rows.slice(0,50).reverse();return {items:shown.map(o=>orderView(o,user.id,views)),previousCursor:rows.length>50?Buffer.from(JSON.stringify({at:shown[0].cursor_at,id:shown[0].id})).toString('base64url'):null};}
  return result(rows, (o) => orderView(o, user.id,views));
}
export async function myWithdrawals(user, query) {
  const [at,id] = cursor(query);
  const { rows } = await pool.query(`SELECT w.*,w.created_at::text cursor_at FROM withdrawals w WHERE user_id=$1
    AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
    ORDER BY created_at DESC,id DESC LIMIT 51`, [user.id, at, id]);
  return result(rows, withdrawalView);
}
