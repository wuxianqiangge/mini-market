import {pool,transaction} from './db.js';
import {fail,requireId} from './security.js';
import {siteSetting} from './siteSettings.js';
export async function acceptBuyerSubscription(user,body){
 const id=requireId(body.orderId),config=(await siteSetting('buyer_notifications')).settings;
 if(!config.enabled)fail('微信交易提醒尚未开启',409);
 if(!Array.isArray(body.accepted) || !body.accepted.length || body.accepted.length>2 || body.accepted.some(k=>!['delivery','refund'].includes(k)))fail('订阅类型无效');
 return transaction(async db=>{
  const {rows}=await db.query('SELECT buyer_id,status FROM orders WHERE id=$1 FOR UPDATE',[id]);
  if(rows[0]?.buyer_id!==user.id)fail('订单不存在',404);
  if(!['WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'].includes(rows[0].status))fail('该订单当前无需订阅提醒',409);
  for(const kind of new Set(body.accepted)){
   if(body.templates?.[kind]!==config.templates[kind].id)fail('通知模板已变化，请刷新后重试',409);
   await db.query(`INSERT INTO buyer_notification_consents(user_id,order_id,kind,template_id) VALUES($1,$2,$3,$4)
    ON CONFLICT(user_id,order_id,kind) DO UPDATE SET template_id=EXCLUDED.template_id,accepted_at=CASE WHEN buyer_notification_consents.template_id=EXCLUDED.template_id THEN buyer_notification_consents.accepted_at ELSE now() END`,[user.id,id,kind,config.templates[kind].id]);
  }
  // This is user intent only, not proof of provider quota; WeChat remains authoritative.
  return {ok:true};
 });
}
export async function buyerNotificationStatus(){
 const config=await siteSetting('buyer_notifications',{fresh:true});
 const counts=(await pool.query('SELECT status,count(*)::int count FROM buyer_notification_tasks GROUP BY status')).rows;
 const failures=(await pool.query("SELECT t.kind,t.status,t.error_code,o.public_no FROM buyer_notification_tasks t JOIN orders o ON o.id=t.order_id WHERE t.status IN ('failed','unknown') ORDER BY t.updated_at DESC,t.id DESC LIMIT 10")).rows.map(r=>({kind:r.kind,status:r.status,code:r.error_code,orderCode:'MM'+String(r.public_no).padStart(6,'0')}));
 return {...config,credentialsConfigured:Boolean(process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET),counts,failures};
}
