import {pool,transaction} from './db.js';import {fail,requireId} from './security.js';import {siteSetting} from './siteSettings.js';
export async function merchantSubscriptionConfig(){const c=(await siteSetting('merchant_notifications')).settings;return {enabled:c.enabled&&Boolean(process.env.WECHAT_APP_ID&&process.env.WECHAT_APP_SECRET),templates:c.enabled?Object.fromEntries(Object.entries(c.templates).map(([k,t])=>[k,t.id])):{}};}
export async function acceptMerchantSubscription(user,body){
 const config=(await siteSetting('merchant_notifications')).settings,kind=body.kind;
 if(!config.enabled||!['order','withdrawal'].includes(kind)||body.templateId!==config.templates[kind]?.id)fail('通知配置已变化，请刷新后重新开启',409);
 const product=kind==='order'&&body.referenceId?requireId(body.referenceId):null;
 const reference=kind==='order'?(product||user.id):requireId(body.referenceId);
 if(product&&(typeof body.grantKey!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(body.grantKey)))fail('提醒授权记录无效，请重新开启');
 return transaction(async db=>{
  if(product&&!(await db.query('SELECT id FROM goods WHERE id=$1 AND seller_id=$2 FOR SHARE',[product,user.id])).rowCount)fail('商品不存在或无权开启提醒',404);
  if(!(await db.query('SELECT id FROM users WHERE id=$1 AND closed_at IS NULL FOR NO KEY UPDATE',[user.id])).rowCount)fail('账号已注销，请重新登录',403);
  if(product){
   const grant=await db.query('INSERT INTO merchant_reminder_grants(user_id,grant_key,good_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING good_id',[user.id,body.grantKey,product]);
   if(!grant.rowCount)return {ok:true,alreadyRecorded:true};
   if(grant.rowCount)await db.query('INSERT INTO merchant_product_reminders(user_id,good_id,template_id,granted) VALUES($1,$2,$3,1) ON CONFLICT(good_id,template_id) DO UPDATE SET granted=merchant_product_reminders.granted+1',[user.id,product,body.templateId]);
  }
  let withdrawal;if(kind==='withdrawal'){withdrawal=(await db.query("SELECT * FROM withdrawals WHERE id=$1 AND user_id=$2 AND status<>'rejected' AND (status<>'paid' OR settled_at>now()-interval '7 days') FOR UPDATE",[reference,user.id])).rows[0];if(!withdrawal)fail('提现申请不存在或无需开启提醒',404);}
  await db.query('INSERT INTO merchant_notification_consents(user_id,kind,reference_id,template_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,kind,reference_id) DO UPDATE SET template_id=EXCLUDED.template_id,accepted_at=clock_timestamp()',[user.id,kind,reference,body.templateId]);
  // The last item may have been purchased while the native authorization panel was open.
  // Only a never-sent pending delivery, or a task skipped for lack of local quota, can be queued.
  if(product)await db.query(`INSERT INTO merchant_notification_tasks(user_id,kind,reference_id,template_id,event_at)
   SELECT $1,'order',o.id,$3,o.paid_at FROM orders o WHERE o.good_id=$2 AND o.seller_id=$1 AND o.status='WAITING_DELIVERY' AND NOT o.risk_hold AND o.paid_at>now()-interval '7 days'
   AND NOT EXISTS(SELECT 1 FROM merchant_notification_tasks t WHERE t.kind='order' AND t.reference_id=o.id AND NOT(t.status='skipped' AND t.error_code='NO_LOCAL_QUOTA'))
   ORDER BY o.paid_at,o.id LIMIT 1 ON CONFLICT(kind,reference_id) DO UPDATE SET status='pending',error_code='',due_at=now(),template_id=EXCLUDED.template_id,quota_reserved=false
   WHERE merchant_notification_tasks.status='skipped' AND merchant_notification_tasks.error_code='NO_LOCAL_QUOTA'`,[user.id,product,body.templateId]);
  // User explicitly asked for this receipt after settlement; do not replay any other history.
  if(withdrawal?.status==='paid'&&withdrawal.settled_at&&withdrawal.payout_reference)await db.query("INSERT INTO merchant_notification_tasks(user_id,kind,reference_id,template_id,event_at) VALUES($1,'withdrawal',$2,$3,$4) ON CONFLICT DO NOTHING",[user.id,reference,body.templateId,withdrawal.settled_at]);
  await db.query("SELECT pg_notify('market_realtime','{\"kind\":\"merchant-reminder\"}')");return {ok:true};
 });
}
export async function merchantNotificationStatus(){const config=await siteSetting('merchant_notifications',{fresh:true});const counts=(await pool.query('SELECT status,count(*)::int count FROM merchant_notification_tasks GROUP BY status')).rows;const failures=(await pool.query("SELECT t.kind,t.error_code code,t.status,CASE WHEN t.kind='order' THEN 'MM'||lpad(o.public_no::text,6,'0') ELSE 'W'||lpad(w.public_no::text,6,'0') END reference FROM merchant_notification_tasks t LEFT JOIN orders o ON t.kind='order' AND o.id=t.reference_id LEFT JOIN withdrawals w ON t.kind='withdrawal' AND w.id=t.reference_id WHERE t.status IN ('failed','unknown') ORDER BY t.updated_at DESC,t.id DESC LIMIT 10")).rows;return {...config,counts,failures,credentialsConfigured:Boolean(process.env.WECHAT_APP_ID&&process.env.WECHAT_APP_SECRET)};}
