import {orderNotificationText} from './orderNotificationText.js';
import {requireId,fail} from './security.js';
import {lockQuotaForOrder} from './merchantQuota.js';
export async function lockOrder(db,id,{quota=false}={}){
 if(quota)await lockQuotaForOrder(db,requireId(id));
 requireId(id);const found=(await db.query('SELECT good_id FROM orders WHERE id=$1',[id])).rows[0];if(!found)fail('订单不存在',404);
 await db.query('SELECT id FROM goods WHERE id=$1 FOR UPDATE',[found.good_id]);
 return (await db.query('SELECT *,clock_timestamp() server_now FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
}
export async function notifyOrder(db,order,kind,content){
 const recipients=kind==='cancelled' && !order.paid_at?[order.buyer_id]:[order.buyer_id,order.seller_id];
 if(['dispute-open','admin-delivery-verified','refund-platform-review'].includes(kind))kind+=':v'+order.dispute_revision;
 for(const user of recipients)await db.query('INSERT INTO notifications(user_id,order_id,kind,content) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[user,order.id,kind,orderNotificationText(order,kind,user===order.seller_id?'seller':'buyer',content)]);
}
