import {buyerMessage,sendOutcome} from './buyerReminderPolicy.js';
export function createBuyerReminderWorker({pool,transaction,getConfig,client,intervalMs=30000,processExtra}){
 let stopped=true,timer,active,lastCleanup=0;
 async function cleanup(){
  if(Date.now()-lastCleanup<=3600000)return;
  // Throttle attempts as well as successes; retention failure must not stop delivery.
  lastCleanup=Date.now();
  try{
   await pool.query("UPDATE buyer_notification_tasks SET status='unknown',error_code='INTERRUPTED',updated_at=now() WHERE id IN (SELECT id FROM buyer_notification_tasks WHERE status='sending' AND updated_at<now()-interval '10 minutes' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("UPDATE buyer_notification_tasks SET status='skipped',error_code='EXPIRED',updated_at=now() WHERE id IN (SELECT id FROM buyer_notification_tasks WHERE status='pending' AND due_at<now()-interval '7 days' ORDER BY due_at,id LIMIT 200)");
   await pool.query("DELETE FROM buyer_notification_tasks WHERE id IN (SELECT id FROM buyer_notification_tasks WHERE status IN ('sent','failed','unknown','skipped') AND updated_at<now()-interval '7 days' ORDER BY updated_at,id LIMIT 200)");
   await pool.query("DELETE FROM buyer_notification_consents WHERE (user_id,order_id,kind) IN (SELECT c.user_id,c.order_id,c.kind FROM buyer_notification_consents c JOIN orders o ON o.id=c.order_id WHERE c.accepted_at<now()-interval '90 days' AND o.status IN ('COMPLETED','CANCELLED','REFUNDED') AND greatest(o.completed_at,o.cancelled_at,o.refunded_at)<now()-interval '7 days' ORDER BY c.accepted_at,c.user_id,c.order_id,c.kind LIMIT 200)");
  }catch{console.error('Buyer reminder retention failed');}
 }
 async function process(){
  await cleanup();
  if(processExtra)try{await processExtra(()=>stopped);}catch{console.error('Merchant reminder check failed');}
  const config=(await getConfig()).settings;if(!config.enabled)return;
  // A crashed in-flight HTTP request may have reached WeChat; never automatically resend it.
  await pool.query("UPDATE buyer_notification_tasks SET status='unknown',error_code='INTERRUPTED',updated_at=now() WHERE id IN (SELECT id FROM buyer_notification_tasks WHERE status='sending' AND updated_at<now()-interval '10 minutes' ORDER BY updated_at,id LIMIT 200)");
  for(let i=0;i<20 && !stopped;i++){
   const task=await transaction(async db=>{
    const r=await db.query("SELECT * FROM buyer_notification_tasks WHERE status='pending' AND due_at<=now() ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED");
    if(!r.rows[0])return null;
    return (await db.query("UPDATE buyer_notification_tasks SET status='sending',attempts=attempts+1,updated_at=now() WHERE id=$1 RETURNING *",[r.rows[0].id])).rows[0];
   });if(!task)break;
   const update=(status,code='',delay=0)=>pool.query("UPDATE buyer_notification_tasks SET status=$2,error_code=$3,due_at=now()+$4*interval '1 second',updated_at=now() WHERE id=$1 AND status='sending'",[task.id,status,code,delay]);
   try{
    const {rows}=await pool.query(`SELECT o.id order_id,o.public_no,o.snapshot,o.price,o.status,u.openid,u.closed_at,n.created_at,
      c.template_id,c.accepted_at FROM orders o JOIN users u ON u.id=o.buyer_id JOIN notifications n ON n.id=$2
      LEFT JOIN buyer_notification_consents c ON c.order_id=o.id AND c.user_id=u.id AND c.kind=$3
      WHERE o.id=$1 AND o.buyer_id=$4`,[task.order_id,task.notification_id,task.kind,task.user_id]);
    const row=rows[0],valid=row && !row.closed_at && row.template_id===config.templates[task.kind].id && row.accepted_at && new Date(row.accepted_at)<=new Date(task.created_at || row.created_at) && new Date(row.created_at)>new Date(Date.now()-7*86400000) && (task.kind==='delivery'?row.status==='DELIVERED':row.status==='REFUNDED');
    if(!valid){await update('skipped','NOT_ELIGIBLE');continue;}
    const message=buyerMessage(config,task.kind,row);
    // Stop before beginning another provider request during a graceful shutdown.
    if(stopped){await update('pending');break;}
    try{await client.request('/cgi-bin/message/subscribe/send',{...message,touser:row.openid});}
    catch(error){const outcome=sendOutcome(error,task.attempts);await update(outcome.status,outcome.code,outcome.delay || 0);continue;}
    await update('sent');
   }catch(error){
    // Includes failed persistence after provider success: outcome unknown, not safe to retry.
    await update('unknown','PROCESSING_UNKNOWN');
   }
  }
 }
 function kick(){if(stopped || active)return active;active=process().catch(()=>console.error('Buyer reminder worker check failed')).finally(()=>{active=null;});return active;}
 return {kick,start(){if(!stopped)return;stopped=false;timer=setInterval(kick,intervalMs);timer.unref?.();kick();},async stop(){stopped=true;clearInterval(timer);await active;}};
}
