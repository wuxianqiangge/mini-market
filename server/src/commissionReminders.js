import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {requireId,fail} from './security.js';
import {requireCurrentLegal} from './legal.js';
import {sendOutcome} from './buyerReminderPolicy.js';
export const commissionTemplate=process.env.COMMISSION_TEMPLATE_ID||'EXAMPLE_TEMPLATE_COMMISSION_CLAIM_ONLY';
export function commissionNotificationConfig(){return {configured:process.env.COMMISSION_NOTIFICATIONS_ENABLED!=='false'&&!commissionTemplate.startsWith('EXAMPLE_')&&!!(process.env.WECHAT_APP_ID&&process.env.WECHAT_APP_SECRET),templateId:commissionTemplate,status:'授权后，有人接单时你将收到微信提醒，点击可查看详情。'};}
export function commissionMessage(task,state='formal'){
 return {template_id:commissionTemplate,page:'pages/commissions/detail?id='+encodeURIComponent(task.commission_id),miniprogram_state:state,lang:'zh_CN',data:{thing1:{value:[...String(task.title||'委托悬赏')].slice(0,20).join('')},time4:{value:new Date(new Date(task.event_at).getTime()+8*3600000).toISOString().slice(0,19).replace('T',' ')},thing5:{value:'有人接单，请查看详情并沟通'}}};
}
export async function queueCommissionReminder(db,c,revision){await db.query('INSERT INTO commission_notification_tasks(id,commission_id,user_id,claim_revision,template_id,title) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[randomUUID(),c.id,c.owner_id,revision,commissionTemplate,c.title]);}
export async function acceptCommissionSubscription(user,id,body){
 requireId(id);requireCurrentLegal(user);if(!commissionNotificationConfig().configured||body.templateId!==commissionTemplate)fail('接单提醒配置已变化，请重新打开委托',409);
 if(typeof body.grantKey!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(body.grantKey))fail('提醒授权凭证无效');
 return transaction(async db=>{
  const c=(await db.query('SELECT c.*,(SELECT coalesce(sum(completed_count),0) FROM commission_order_totals WHERE commission_id=c.id) completed_count FROM commissions c WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!c||c.owner_id!==user.id)fail('只能为自己发布的悬赏开启提醒',403);
  const current=(await db.query('SELECT * FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id])).rows[0];requireCurrentLegal(current);
  if(Number(c.completed_count)>=c.quantity||c.moderation==='hidden'||!['open','in_progress'].includes(c.status)||!c.claim_user_id&&new Date(c.expires_at)<=new Date())fail('委托已结束，无需开启提醒',409);
  const grant=await db.query('INSERT INTO commission_notification_grants(user_id,grant_key,commission_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING commission_id',[user.id,body.grantKey,id]);
  if(!grant.rowCount){const old=(await db.query('SELECT commission_id FROM commission_notification_grants WHERE user_id=$1 AND grant_key=$2',[user.id,body.grantKey])).rows[0];if(old.commission_id!==id)fail('授权凭证已用于其他委托',409);return {ok:true,alreadyRecorded:true};}
  await db.query('INSERT INTO commission_notification_consents(commission_id,user_id,template_id,granted) VALUES($1,$2,$3,1) ON CONFLICT(commission_id) DO UPDATE SET granted=commission_notification_consents.granted+1,accepted_at=clock_timestamp(),template_id=EXCLUDED.template_id',[id,user.id,commissionTemplate]);
  // Explicit opt-in may also target a still-active legacy claim from before
  // this feature was deployed. Use its actual recorded acceptance time.
  if(c.claim_user_id)await db.query(`INSERT INTO commission_notification_tasks(id,commission_id,user_id,claim_revision,template_id,title,event_at)
   SELECT $1,$2,$3,$4,$5,$6,e.created_at FROM commission_events e WHERE e.commission_id=$2 AND e.action='claimed' AND e.created_at>now()-interval '7 days' ORDER BY e.id DESC LIMIT 1 ON CONFLICT DO NOTHING`,[randomUUID(),id,user.id,c.claim_revision,commissionTemplate,c.title]);
  // Covers a claim that happened while the native permission panel was open.
  await db.query("UPDATE commission_notification_tasks SET status='pending',error_code='',due_at=now(),updated_at=now() WHERE commission_id=$1 AND claim_revision=$2 AND status='skipped' AND error_code='NO_AUTH' AND event_at>now()-interval '7 days'",[id,c.claim_revision]);
  return {ok:true};
 });
}
export function createCommissionReminderProcessor({pool,transaction,client,getState=async()=> 'formal'}){
 let cleaned=0;
 return async function process(stopped=()=>false){
  if(!commissionNotificationConfig().configured)return;
  if(Date.now()-cleaned>3600000){cleaned=Date.now();
   await pool.query("UPDATE commission_notification_tasks SET status='unknown',error_code='INTERRUPTED',updated_at=now() WHERE id IN(SELECT id FROM commission_notification_tasks WHERE status='sending' AND updated_at<now()-interval '10 minutes' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("UPDATE commission_notification_tasks SET status='skipped',error_code='EXPIRED',updated_at=now() WHERE id IN(SELECT id FROM commission_notification_tasks WHERE status='pending' AND event_at<now()-interval '7 days' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("DELETE FROM commission_notification_tasks WHERE id IN(SELECT id FROM commission_notification_tasks WHERE status IN ('sent','failed','unknown','skipped') AND updated_at<now()-interval '30 days' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("DELETE FROM commission_notification_grants WHERE (user_id,grant_key) IN(SELECT user_id,grant_key FROM commission_notification_grants WHERE created_at<now()-interval '90 days' ORDER BY created_at,user_id,grant_key LIMIT 200)");
  }
  for(let i=0;i<20&&!stopped();i++){
   const task=await transaction(async db=>{const t=(await db.query("SELECT * FROM commission_notification_tasks WHERE status='pending' AND due_at<=now() ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];if(!t)return null;return (await db.query("UPDATE commission_notification_tasks SET status='sending',attempts=attempts+1,updated_at=now() WHERE id=$1 RETURNING *",[t.id])).rows[0];});if(!task)break;
   const update=(status,code='',delay=0)=>pool.query("UPDATE commission_notification_tasks SET status=$2,error_code=$3,due_at=now()+$4*interval '1 second',updated_at=now() WHERE id=$1 AND status='sending'",[task.id,status,code,delay]);
   try{
    const c=(await pool.query('SELECT c.status,c.claim_user_id,c.claim_revision,c.moderation,u.openid,u.closed_at,s.granted,s.used,s.template_id FROM commissions c JOIN users u ON u.id=c.owner_id LEFT JOIN commission_notification_consents s ON s.commission_id=c.id AND s.user_id=c.owner_id WHERE c.id=$1 AND c.owner_id=$2',[task.commission_id,task.user_id])).rows[0];
    if(!c||c.closed_at||c.status!=='in_progress'||!c.claim_user_id||c.moderation!=='visible'||String(c.claim_revision)!==String(task.claim_revision)||task.template_id!==commissionTemplate){await update('skipped','NOT_ELIGIBLE');continue;}
    if(!task.quota_reserved){const reserved=await transaction(async db=>{
     // Grant saving locks this same commission first. Persist NO_AUTH before
     // releasing it, so a simultaneous native grant cannot miss task revival.
     const fresh=(await db.query('SELECT claim_revision,status,moderation FROM commissions WHERE id=$1 FOR SHARE',[task.commission_id])).rows[0];
     if(!fresh||String(fresh.claim_revision)!==String(task.claim_revision)||fresh.status!=='in_progress'||fresh.moderation!=='visible'){await db.query("UPDATE commission_notification_tasks SET status='skipped',error_code='NOT_ELIGIBLE',updated_at=now() WHERE id=$1 AND status='sending'",[task.id]);return false;}
     const r=await db.query('UPDATE commission_notification_consents SET used=used+1 WHERE commission_id=$1 AND user_id=$2 AND template_id=$3 AND used<granted RETURNING commission_id',[task.commission_id,task.user_id,commissionTemplate]);
     if(r.rowCount)await db.query('UPDATE commission_notification_tasks SET quota_reserved=true WHERE id=$1',[task.id]);
     else await db.query("UPDATE commission_notification_tasks SET status='skipped',error_code='NO_AUTH',updated_at=now() WHERE id=$1 AND status='sending'",[task.id]);return !!r.rowCount;
    });if(!reserved)continue;}
    if(stopped()){await update('pending');break;}
    try{await client.request('/cgi-bin/message/subscribe/send',{...commissionMessage(task,await getState()),touser:c.openid});}catch(error){const outcome=sendOutcome(error,task.attempts);await update(outcome.status,outcome.code,outcome.delay||0);continue;}
    await update('sent');
   }catch{await update('unknown','PROCESSING_UNKNOWN');}
  }
 };
}


