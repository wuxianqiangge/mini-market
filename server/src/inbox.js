import {loadImageViews} from './imageViews.js';
import {orderNotificationText} from './orderNotificationText.js';
import {displayCode} from './workspace.js';
import { pool } from './db.js';
import { fail } from './security.js';

export async function inboxSummary(user, db = pool) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM messages WHERE recipient_id=$1 AND read_at IS NULL AND id>coalesce((SELECT hidden_before FROM conversation_preferences WHERE user_id=$1 AND peer_id=messages.sender_id),0) AND NOT EXISTS(SELECT 1 FROM users WHERE id=messages.sender_id AND closed_at IS NOT NULL)) chat_unread,
    (SELECT count(DISTINCT order_id) FROM notifications n JOIN orders o ON o.id=n.order_id WHERE n.user_id=$1 AND n.read_at IS NULL AND NOT(o.seller_id=$1 AND o.status='CANCELLED')) order_unread,
    (SELECT count(*) FROM orders WHERE seller_id=$1 AND status='WAITING_DELIVERY') awaiting_delivery,
    (SELECT count(*) FROM orders WHERE buyer_id=$1 AND status='DELIVERED') awaiting_receipt,
    greatest((SELECT max(closed_at) FROM users WHERE closed_at IS NOT NULL),
      (SELECT max(created_at) FROM account_restorations))::text privacy_version`, [user.id]);
  const r = rows[0];
  return { privacyVersion:r.privacy_version || 'none',chatUnread:Number(r.chat_unread), orderUnread:Number(r.order_unread),
    awaitingDelivery:Number(r.awaiting_delivery), awaitingReceipt:Number(r.awaiting_receipt) };
}
function cursorId(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value)>9223372036854775807n) fail('通知编号无效');
  return value;
}
export async function orderNotifications(user, query) {
  const before=query.get('before'); if(before) cursorId(before);
  const {rows}=await pool.query(`SELECT n.*,o.status,o.snapshot,o.buyer_id,o.payment_channel,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at FROM notifications n
    JOIN orders o ON o.id=n.order_id WHERE n.user_id=$1 AND NOT(o.seller_id=$1 AND o.status='CANCELLED') AND ($2::bigint IS NULL OR n.id<$2::bigint)
    ORDER BY n.id DESC LIMIT 31`,[user.id,before || null]);
  return {items:rows.slice(0,30).map(n=>({id:String(n.id),orderId:n.order_id,kind:n.kind,content:orderNotificationText(n,n.kind,n.buyer_id===user.id?'buyer':'seller',n.content),
    title:n.seller_closed_at?'历史商品（卖家已注销）':n.snapshot.title,status:n.status,role:n.buyer_id===user.id?'buyer':'seller',read:!!n.read_at,createdAt:new Date(n.created_at).getTime()})),
    nextCursor:rows.length>30?String(rows[29].id):null};
}
export async function readOrderNotifications(user, body) {
  // Only explicitly displayed IDs may be acknowledged; never mark unseen future rows read.
  if(!Array.isArray(body.ids) || !body.ids.length || body.ids.length>30) fail('请选择已查看的通知');
  const ids=[...new Set(body.ids.map(cursorId))];
  await pool.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND id=ANY($2::bigint[]) AND read_at IS NULL',[user.id,ids]);
  return inboxSummary(user);
}

export function notificationConfiguration() {
  return {inApp:true,officialAccount:{enabled:false,status:'reserved',
    message:'服务号尚未接入；买家小程序订阅提醒单独配置，需用户主动授权，并以微信实际发送结果为准。'}};
}

export async function notificationThreads(user,query){
 const before=query.get('before');if(before)cursorId(before);
 const {rows}=await pool.query(`SELECT t.latest_id,n.kind,n.content,n.created_at,o.id order_id,o.public_no,o.status,o.snapshot,o.buyer_id,o.payment_channel,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at,
  EXISTS(SELECT 1 FROM notifications u WHERE u.user_id=t.user_id AND u.order_id=t.order_id AND u.read_at IS NULL) unread
  FROM order_notification_threads t JOIN notifications n ON n.id=t.latest_id JOIN orders o ON o.id=t.order_id
  WHERE t.user_id=$1 AND NOT(o.seller_id=$1 AND o.status='CANCELLED') AND ($2::bigint IS NULL OR t.latest_id<$2::bigint)
  ORDER BY t.latest_id DESC LIMIT 31`,[user.id,before || null]);
 const views=await loadImageViews(pool,rows.slice(0,30).map(n=>n.snapshot.image));
 return {items:rows.slice(0,30).map(n=>({id:String(n.latest_id),orderId:n.order_id,orderCode:displayCode('MM',n.public_no),
  title:n.seller_closed_at?'历史商品（卖家已注销）':n.snapshot.title,image:n.seller_closed_at?'':n.snapshot.image,listImage:n.seller_closed_at?'':views.get(n.snapshot.image)?.listUrl || n.snapshot.image,status:n.status,role:n.buyer_id===user.id?'buyer':'seller',content:orderNotificationText(n,n.kind,n.buyer_id===user.id?'buyer':'seller',n.content),
  read:!n.unread,createdAt:new Date(n.created_at).getTime()})),nextCursor:rows.length>30?String(rows[29].latest_id):null};
}
export async function notificationHistory(user,id,query){
 const {requireId}=await import('./security.js');requireId(id);
 const before=query.get('before');if(before)cursorId(before);
 const {rows}=await pool.query('SELECT n.id,n.kind,n.content,n.created_at,o.buyer_id,o.payment_channel FROM notifications n JOIN orders o ON o.id=n.order_id WHERE n.user_id=$1 AND NOT(o.seller_id=$1 AND o.status=\'CANCELLED\') AND n.order_id=$2 AND ($3::bigint IS NULL OR n.id<$3) ORDER BY n.id DESC LIMIT 31',[user.id,id,before || null]);
 return {items:rows.slice(0,30).map(n=>({id:String(n.id),content:orderNotificationText(n,n.kind,n.buyer_id===user.id?'buyer':'seller',n.content),createdAt:new Date(n.created_at).getTime()})),nextCursor:rows.length>30?String(rows[29].id):null};
}
export async function readNotificationThread(user,id,body){
 const {requireId}=await import('./security.js');requireId(id);const seen=cursorId(body.seenId);
 // Anchor must belong to this account and this order. New events beyond it remain unread.
 const result=await pool.query('SELECT 1 FROM notifications WHERE user_id=$1 AND order_id=$2 AND id=$3',[user.id,id,seen]);
 if(!result.rowCount)fail('通知不存在',404);
 await pool.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND order_id=$2 AND id<=$3 AND read_at IS NULL',[user.id,id,seen]);
 return inboxSummary(user);
}

export async function readAllOrderNotifications(user){
 await pool.query('UPDATE notifications SET read_at=statement_timestamp() WHERE user_id=$1 AND read_at IS NULL',[user.id]);
 return inboxSummary(user);
}
