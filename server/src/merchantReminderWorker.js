import {merchantMessage} from './merchantReminderPolicy.js';import {sendOutcome} from './buyerReminderPolicy.js';
// Uses the buyer reminder scheduler and shared access-token client; no new timer.
export function createMerchantReminderProcessor({pool,transaction,getConfig,client}){
 let lastCleanup=0;
 return async function process(stopped=()=>false){
  if(Date.now()-lastCleanup>3600000){lastCleanup=Date.now();
   await pool.query("UPDATE merchant_notification_tasks SET status='unknown',error_code='INTERRUPTED',updated_at=now() WHERE id IN(SELECT id FROM merchant_notification_tasks WHERE status='sending' AND updated_at<now()-interval '10 minutes' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("UPDATE merchant_notification_tasks SET status='skipped',error_code='EXPIRED',updated_at=now() WHERE id IN(SELECT id FROM merchant_notification_tasks WHERE status='pending' AND event_at<now()-interval '7 days' ORDER BY due_at,id LIMIT 200)");
   await pool.query("DELETE FROM merchant_notification_tasks WHERE id IN(SELECT id FROM merchant_notification_tasks WHERE status IN ('sent','failed','unknown','skipped') AND updated_at<now()-interval '7 days' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("DELETE FROM merchant_reminder_grants WHERE (user_id,grant_key) IN(SELECT user_id,grant_key FROM merchant_reminder_grants WHERE created_at<now()-interval '90 days' ORDER BY created_at,user_id,grant_key LIMIT 200)");
   await pool.query("DELETE FROM merchant_notification_consents WHERE (user_id,kind,reference_id) IN(SELECT user_id,kind,reference_id FROM merchant_notification_consents WHERE accepted_at<now()-interval '90 days' ORDER BY accepted_at,user_id,kind,reference_id LIMIT 200)");
  }
  const config=(await getConfig()).settings;if(!config.enabled)return;
  for(let i=0;i<20&&!stopped();i++){
   const task=await transaction(async db=>{const t=(await db.query("SELECT * FROM merchant_notification_tasks WHERE status='pending' AND due_at<=now() ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];if(!t)return null;return (await db.query("UPDATE merchant_notification_tasks SET status='sending',attempts=attempts+1,updated_at=now() WHERE id=$1 RETURNING *",[t.id])).rows[0];});if(!task)break;
   const update=(status,code='',delay=0)=>pool.query("UPDATE merchant_notification_tasks SET status=$2,error_code=$3,due_at=now()+$4*interval '1 second',updated_at=now() WHERE id=$1 AND status='sending'",[task.id,status,code,delay]);
   try{
    const user=(await pool.query('SELECT openid,closed_at FROM users WHERE id=$1',[task.user_id])).rows[0];
    const row=(await pool.query(task.kind==='order'?"SELECT id reference_id,good_id,public_no,snapshot,price amount,status,risk_hold,paid_at event_at FROM orders WHERE id=$1 AND seller_id=$2":"SELECT id reference_id,public_no,net,status,payout_channel,payout_reference,settled_at event_at FROM withdrawals WHERE id=$1 AND user_id=$2",[task.reference_id,task.user_id])).rows[0];
    const consent=(await pool.query('SELECT template_id,reference_id FROM merchant_notification_consents WHERE user_id=$1 AND kind=$2 AND (reference_id=$3 OR reference_id=$4) ORDER BY (reference_id=$4) DESC LIMIT 1',[task.user_id,task.kind,task.kind==='order'?task.user_id:task.reference_id,task.kind==='order'?row?.good_id||task.user_id:task.reference_id])).rows[0];
    const valid=user&&!user.closed_at&&row&&consent?.template_id===task.template_id&&task.template_id===config.templates[task.kind]?.id&&row.event_at&&new Date(row.event_at)>new Date(Date.now()-7*86400000)&&(task.kind==='order'?row.status==='WAITING_DELIVERY'&&!row.risk_hold:row.status==='paid'&&row.payout_reference);
    if(!valid){await update('skipped','NOT_ELIGIBLE');continue;}const message=merchantMessage(config,task.kind,row);
    if(stopped()){await update('pending');break;}
    if(task.kind==='order'&&consent.reference_id===row.good_id&&!task.quota_reserved){const reserved=await transaction(async db=>{await db.query('SELECT good_id FROM merchant_product_reminders WHERE good_id=$1 AND user_id=$2 AND template_id=$3 FOR UPDATE',[row.good_id,task.user_id,task.template_id]);const r=await db.query('UPDATE merchant_product_reminders SET used=used+1 WHERE good_id=$1 AND user_id=$2 AND template_id=$3 AND used<granted RETURNING good_id',[row.good_id,task.user_id,task.template_id]);if(!r.rowCount){await db.query("UPDATE merchant_notification_tasks SET status='skipped',error_code='NO_LOCAL_QUOTA',updated_at=now() WHERE id=$1 AND status='sending'",[task.id]);return false;}await db.query('UPDATE merchant_notification_tasks SET quota_reserved=true WHERE id=$1',[task.id]);return true;});if(!reserved)continue;}
    const quotaBeforeSend=task.kind==='order'?(await pool.query('SELECT granted FROM merchant_product_reminders WHERE good_id=$1 AND user_id=$2 AND template_id=$3',[row.good_id,task.user_id,task.template_id])).rows[0]?.granted:null;
    try{await client.request('/cgi-bin/message/subscribe/send',{...message,touser:user.openid});}catch(error){if(Number(error.wechatCode)===43101&&quotaBeforeSend!==null&&quotaBeforeSend!==undefined)await pool.query('UPDATE merchant_product_reminders SET used=greatest(used,least(granted,$4)) WHERE good_id=$1 AND user_id=$2 AND template_id=$3',[row.good_id,task.user_id,task.template_id,quotaBeforeSend]);const outcome=sendOutcome(error,task.attempts);await update(outcome.status,outcome.code,outcome.delay||0);continue;}
    await update('sent');
   }catch{await update('unknown','PROCESSING_UNKNOWN');}
  }
 };
}
