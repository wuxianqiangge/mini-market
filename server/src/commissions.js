import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {fail,requireId,requireProfile,idempotent} from './security.js';
import {requireCurrentLegal} from './legal.js';
import {assertAccountAllowed} from './operations.js';
import {checkout} from './orders.js';
import {sharedWechatApi} from './wechatApi.js';
import {commissionNotificationConfig,queueCommissionReminder} from './commissionReminders.js';
import {validateCommission,validateResponse,validateCommissionSettings,effectiveCommission,commissionTypes,commissionStates,text} from './commissionPolicy.js';

const counts=`coalesce(t.active_count,0) active_count,coalesce(t.completed_count,0) completed_count,coalesce(t.total_count,0) total_count`;
const selection=`SELECT c.*,c.created_at::text created_cursor,c.expires_at::text expiry_cursor,${counts},
 CASE WHEN u.closed_at IS NOT NULL THEN '已注销用户' WHEN u.public_profile_at IS NOT NULL THEN u.nickname ELSE '藏家'||u.public_no::text END owner_name,
 CASE WHEN p.closed_at IS NOT NULL THEN '已注销用户' WHEN p.public_profile_at IS NOT NULL THEN p.nickname ELSE '藏家'||p.public_no::text END claimant_name,
 u.closed_at owner_closed,p.closed_at claimant_closed FROM commissions c JOIN users u ON u.id=c.owner_id
 LEFT JOIN users p ON p.id=c.claim_user_id LEFT JOIN commission_order_totals t ON t.commission_id=c.id`;
const stateSql=`CASE WHEN c.status='cancelled' THEN 'cancelled' WHEN coalesce(t.completed_count,0)>=c.quantity THEN 'completed'
 WHEN c.claim_user_id IS NOT NULL THEN 'in_progress' WHEN c.status='expired' OR c.expires_at<=clock_timestamp() THEN 'expired' ELSE 'open' END`;
function view(row,viewer){
 const status=effectiveCommission(row),participant=viewer&&(viewer.id===row.owner_id||viewer.id===row.claim_user_id);
 return {id:row.id,type:row.type,typeLabel:commissionTypes[row.type],title:row.title,description:row.description,details:row.details,quantity:row.quantity,
  budgetMinor:row.budget===null?null:Number(row.budget),status,statusLabel:commissionStates[status],moderation:row.moderation,
  ...(participant?{moderationReason:row.moderation_reason}:{}),revision:String(row.revision),owner:{userId:row.owner_id,name:row.owner_name},
  claimant:row.claim_user_id?{userId:row.claim_user_id,name:row.claimant_name}:null,responseCount:row.claim_user_id?1:0,
  activeOrders:Number(row.active_count||0),completedOrders:Number(row.completed_count||0),createdAt:new Date(row.created_at).getTime(),expiresAt:new Date(row.expires_at).getTime(),
  isOwner:viewer?.id===row.owner_id,isClaimant:viewer?.id===row.claim_user_id,canClaim:row.moderation==='visible'&&status==='open'&&viewer?.id!==row.owner_id&&!row.owner_closed,
  canCancel:viewer?.id===row.owner_id&&['open','in_progress'].includes(status)&&Number(row.active_count||0)===0,
  canWithdraw:status==='in_progress'&&viewer?.id===row.claim_user_id&&Number(row.active_count||0)===0&&Number(row.completed_count||0)===0,
  canBuy:viewer?.id===row.owner_id&&row.moderation==='visible'&&status==='in_progress'&&Number(row.active_count||0)+Number(row.completed_count||0)<row.quantity};
}
async function moderateText(user,value){
 // Do not hold business locks during the provider call. A failure queues review,
 // never silently publishes unchecked content.
 if(!process.env.WECHAT_APP_ID||!process.env.WECHAT_APP_SECRET||!user.openid)return 'pending';
 try{
  const r=await sharedWechatApi().request('/wxa/msg_sec_check',{openid:user.openid,version:2,scene:3,title:value.title,content:[value.title,value.description,JSON.stringify(value.details)].join('\n')});
  if(r.result?.suggest==='pass')return 'visible';
  if(r.result?.suggest==='risky'||r.result?.suggest==='block')fail('内容未通过安全检查，请修改游戏相关需求');
  return 'pending';
 }catch(error){if(error.status===400)throw error;return 'pending';}
}
async function event(db,id,actor,action,details={}){await db.query('INSERT INTO commission_events(commission_id,actor,action,details) VALUES($1,$2,$3,$4)',[id,actor,action,details]);}
async function locked(db,id){
 requireId(id);await db.query('SELECT id FROM commissions WHERE id=$1 FOR UPDATE',[id]);
 const row=(await db.query(selection+' WHERE c.id=$1',[id])).rows[0];if(!row)fail('委托不存在',404);return row;
}
async function notifyPair(db,c,claimant,action){
 const ids=[c.owner_id,claimant].sort();
 // Same pair lock/sequence allocation order as normal chat writes.
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[ids.join(':')]);
 const messages=action==='claimed'?[
  [claimant,c.owner_id,`你的「${c.title}」已有人接单，点击委托卡片查看并与对方沟通。接单不代表付款，请自行核实商品并购买。`],
  [c.owner_id,claimant,`你已接下「${c.title}」，请与发布人沟通后自行上架商品，由发布人自行购买。未下单前不会自动产生付款。`],
 ]:[
  [claimant,c.owner_id,`「${c.title}」${action==='withdrawn'?'的接单人已放弃接单':'已取消剩余需求'}，请查看委托最新状态。已有订单请按订单规则处理。`],
  [c.owner_id,claimant,`「${c.title}」${action==='withdrawn'?'已放弃接单':'已取消剩余需求'}，请查看委托最新状态。`],
 ];
 for(const [sender,recipient,content] of messages)await db.query("INSERT INTO messages(sender_id,recipient_id,content,message_kind,commission_id) VALUES($1,$2,$3,'commission_system',$4)",[sender,recipient,'【系统提醒·委托悬赏】'+content,c.id]);
}
function queryPlan(params,user,admin=false){
 const scope=params.get('scope')||'hall',type=params.get('type')||'all',sort=params.get('sort')||'latest',status=params.get('status')||'all',moderation=params.get('moderation')||'all';
 if(!['hall','mine','claims'].includes(scope)||!['all',...Object.keys(commissionTypes)].includes(type)||!['latest','expiry'].includes(sort)||!['all',...Object.keys(commissionStates)].includes(status))fail('委托筛选参数无效');
 if(!admin&&scope!=='hall'&&!user)fail('请先登录',401);
 const where=[],args=[];const arg=value=>{args.push(value);return '$'+args.length;};
 if(!admin&&scope==='hall')where.push("c.moderation='visible'","c.status='open'","c.claim_user_id IS NULL","c.expires_at>clock_timestamp()","u.closed_at IS NULL");
 if(!admin&&scope==='mine')where.push('c.owner_id='+arg(user.id));
 if(!admin&&scope==='claims')where.push('EXISTS(SELECT 1 FROM commission_responses r WHERE r.commission_id=c.id AND r.user_id='+arg(user.id)+')');
 if(type!=='all')where.push('c.type='+arg(type));
 if(admin&&moderation!=='all'){if(!['visible','hidden','pending'].includes(moderation))fail('内容状态无效');where.push('c.moderation='+arg(moderation));}
 if(status!=='all')where.push('('+stateSql+')='+arg(status));
 const search=(params.get('user')||'').trim();
 if(admin&&search){if(search.length>100)fail('搜索内容过长');const n=arg(search);where.push(`(u.id::text=${n} OR u.nickname ILIKE '%'||${n}||'%' OR ('U'||lpad(u.public_no::text,6,'0'))=${n} OR p.id::text=${n} OR p.nickname ILIKE '%'||${n}||'%')`);}
 const field=sort==='expiry'?'c.expires_at':'c.created_at',direction=sort==='expiry'?'ASC':'DESC',cursor=params.get('cursor');
 const stamp=[scope,type,sort,status,moderation,admin?search:user?.id||'public'].join(':');
 if(cursor){let c;try{if(cursor.length>1000)throw Error();c=JSON.parse(Buffer.from(cursor,'base64url'));if(c.scope!==stamp||!Number.isFinite(Date.parse(c.at)))throw Error();requireId(c.id);}catch{fail('分页条件已变化，请重新加载');}where.push(`(${field},c.id)${sort==='expiry'?'>':'<'}(${arg(c.at)}::timestamptz,${arg(c.id)}::uuid)`);}
 return {where:where.length?' WHERE '+where.join(' AND '):'',args,order:` ORDER BY ${field} ${direction},c.id ${direction}`,stamp,sort,limit:admin?50:20};
}
export function createCommissionService({moderate=moderateText}={}){
 async function settings(db=pool){const r=(await db.query('SELECT * FROM commission_settings WHERE id=1')).rows[0];if(!r)fail('委托悬赏尚未初始化',503);return {maxActive:r.max_active,maxHours:r.max_hours,revision:String(r.revision),wechat:commissionNotificationConfig()};}
 async function saveSettings(body,actor){const v=validateCommissionSettings(body);return transaction(async db=>{
  const r=await db.query('UPDATE commission_settings SET max_active=$1,max_hours=$2,revision=revision+1,updated_at=clock_timestamp() WHERE id=1 AND revision=$3 RETURNING *',[v.maxActive,v.maxHours,v.revision]);if(!r.rowCount)fail('配置已变化，请重新读取',409);
  await db.query("INSERT INTO platform_audit(actor,action,details) VALUES($1,'commission-settings',$2)",[actor,v]);return settings(db);
 });}
 async function list(user,params=new URLSearchParams(),admin=false){
  const plan=queryPlan(params,user,admin),rows=(await pool.query(selection+plan.where+plan.order+' LIMIT '+(plan.limit+1),plan.args)).rows;
  const page=rows.slice(0,plan.limit),last=page.at(-1);return {items:page.map(r=>view(r,user)),nextCursor:rows.length>plan.limit?Buffer.from(JSON.stringify({scope:plan.stamp,at:plan.sort==='expiry'?last.expiry_cursor:last.created_cursor,id:last.id})).toString('base64url'):null,serverTime:Date.now()};
 }
 async function detail(user,id,admin=false){
  requireId(id);const row=(await pool.query(selection+' WHERE c.id=$1',[id])).rows[0];if(!row)fail('委托不存在或已关闭',404);
  const involved=user&&(user.id===row.owner_id||(await pool.query('SELECT 1 FROM commission_responses WHERE commission_id=$1 AND user_id=$2',[id,user.id])).rowCount);
  if(!admin&&!involved&&(row.moderation!=='visible'||row.owner_closed))fail('委托不存在或已关闭',404);
  const result=view(row,user);
  if(user?.id===row.owner_id){const r=(await pool.query('SELECT granted,used FROM commission_notification_consents WHERE commission_id=$1 AND user_id=$2',[id,user.id])).rows[0];result.reminder={...commissionNotificationConfig(),remaining:r?r.granted-r.used:0};}
  if(involved||admin){
   const response=(await pool.query(`SELECT r.*,CASE WHEN u.closed_at IS NOT NULL THEN '已注销用户' WHEN u.public_profile_at IS NOT NULL THEN u.nickname ELSE '藏家'||u.public_no::text END name FROM commission_responses r JOIN users u ON u.id=r.user_id WHERE r.commission_id=$1 ${admin||user?.id===row.owner_id?'':'AND r.user_id=$2'} ORDER BY r.updated_at DESC,r.id DESC LIMIT 21`,admin||user?.id===row.owner_id?[id]:[id,user.id])).rows;
   result.responses=response.slice(0,20).map(r=>({id:r.id,userId:r.user_id,name:r.name,status:r.status,note:r.note,quoteMinor:r.quote===null?null:Number(r.quote),revision:String(r.revision)}));
   result.response=result.responses.find(r=>r.status==='active')||result.responses.find(r=>r.userId===user?.id)||null;
   result.orders=(await pool.query('SELECT o.id,o.public_no,o.good_id,o.status,o.price::text FROM commission_orders l JOIN orders o ON o.id=l.order_id WHERE l.commission_id=$1'+(admin?'':' AND (o.buyer_id=$2 OR o.seller_id=$2)')+' ORDER BY l.created_at DESC,l.order_id DESC LIMIT 100',admin?[id]:[id,user.id])).rows.map(o=>({id:o.id,orderCode:'MM'+String(o.public_no).padStart(6,'0'),goodId:o.good_id,status:o.status,priceMinor:Number(o.price)}));
  }
  if(admin)result.events=(await pool.query('SELECT id::text,actor,action,details,created_at FROM commission_events WHERE commission_id=$1 ORDER BY id DESC LIMIT 50',[id])).rows;
  return result;
 }
 async function create(user,body,key){
  requireCurrentLegal(user);requireProfile(user);
  const rules=await settings(),valid=validateCommission(body,rules.maxHours),visibility=await moderate(user,valid);
  return transaction(async db=>{
   // Share lock serializes successful setting changes against quota decisions.
   const rules=(await db.query('SELECT * FROM commission_settings WHERE id=1 FOR SHARE')).rows[0];validateCommission(body,rules.max_hours);
   await assertAccountAllowed(db,user.id,'listing');const current=(await db.query('SELECT * FROM users WHERE id=$1',[user.id])).rows[0];requireCurrentLegal(current);
   return idempotent(db,user,'commission-create',key,valid,async()=>{
    const active=(await db.query(`SELECT count(*)::int n FROM commissions c LEFT JOIN commission_order_totals t ON t.commission_id=c.id
     WHERE c.owner_id=$1 AND c.status NOT IN ('cancelled','expired') AND (c.claim_user_id IS NOT NULL OR c.expires_at>clock_timestamp()) AND coalesce(t.completed_count,0)<c.quantity`,[user.id])).rows[0].n;
    if(active>=rules.max_active)fail(rules.max_active===0?'委托发布已暂停':'有效委托已达上限 '+rules.max_active+' 条',409);
    const id=randomUUID();await db.query(`INSERT INTO commissions(id,owner_id,type,title,description,details,quantity,budget,expires_at,moderation)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+$9*interval '1 hour',$10)`,[id,user.id,valid.type,valid.title,valid.description,valid.details,valid.quantity,valid.budgetMinor,valid.hours,visibility]);
    await event(db,id,user.id,'created',{hours:valid.hours,moderation:visibility});const row=(await db.query(selection+' WHERE c.id=$1',[id])).rows[0];return view(row,user);
   });
  });
 }
 async function claim(user,id,body,key){
  requireCurrentLegal(user);requireProfile(user);const valid=validateResponse(body);requireId(id);
  return transaction(db=>idempotent(db,user,'commission-claim',key,{id,...valid},async()=>{
   const c=await locked(db,id);if(c.owner_id===user.id)fail('不能接自己的悬赏');
   if(c.moderation!=='visible'||effectiveCommission(c)!=='open')fail(c.claim_user_id?'悬赏已被接单':'悬赏已过期或关闭',409);
   for(const uid of [c.owner_id,user.id].sort())await assertAccountAllowed(db,uid,'trading');
   const people=(await db.query('SELECT * FROM users WHERE id=ANY($1::uuid[])',[[c.owner_id,user.id]])).rows;for(const p of people)requireCurrentLegal(p);
   // Recheck the server clock after waiting for account locks.
   if(new Date(c.expires_at)<=new Date((await db.query('SELECT clock_timestamp() now')).rows[0].now))fail('悬赏已过期',409);
   const response=(await db.query(`INSERT INTO commission_responses(id,commission_id,user_id,quote,note) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(commission_id,user_id) DO UPDATE SET quote=EXCLUDED.quote,note=EXCLUDED.note,status='active',revision=commission_responses.revision+1,updated_at=clock_timestamp() RETURNING id`,[randomUUID(),id,user.id,valid.quoteMinor ?? (c.budget===null?null:Number(c.budget)),valid.note])).rows[0];
   await db.query("UPDATE commissions SET claim_user_id=$2,status='in_progress',claim_revision=claim_revision+1,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",[id,user.id]);
   await notifyPair(db,c,user.id,'claimed');await event(db,id,user.id,'claimed',{responseId:response.id});await queueCommissionReminder(db,c,String(BigInt(c.claim_revision)+1n));return {ok:true,id,responseId:response.id};
  }));
 }
 async function respond(user,id,body){const valid=validateResponse(body);return transaction(async db=>{
  const c=await locked(db,id);if(c.claim_user_id!==user.id)fail('无权修改此接单',403);
  if(effectiveCommission(c)!=='in_progress'||Number(c.active_count)>0||Number(c.completed_count)>0)fail('已有交易，不能修改接单意向',409);
  await db.query('UPDATE commission_responses SET quote=$3,note=$4,revision=revision+1,updated_at=clock_timestamp() WHERE commission_id=$1 AND user_id=$2 AND status=\'active\'',[id,user.id,valid.quoteMinor ?? (c.budget===null?null:Number(c.budget)),valid.note]);
  await event(db,id,user.id,'response-updated');return {ok:true};
 });}
 async function action(user,id,body){if(!['cancel','withdraw'].includes(body.action))fail('委托操作无效');return transaction(async db=>{
  const c=await locked(db,id),owner=body.action==='cancel';
  if((owner?c.owner_id:c.claim_user_id)!==user.id)fail('无权处理此委托',403);
  const state=effectiveCommission(c);if((owner&&state==='cancelled')||(!owner&&!c.claim_user_id))return {ok:true};
  if(!['open','in_progress'].includes(state))fail('委托已结束',409);
  if(Number(c.active_count)>0||!owner&&Number(c.completed_count)>0)fail('有关联订单，请先按订单规则处理，不能直接取消或更换接单人',409);
  if(c.claim_user_id){
   for(const uid of [c.owner_id,c.claim_user_id].sort())await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',[uid]);
   await notifyPair(db,c,c.claim_user_id,owner?'cancelled':'withdrawn');
   await db.query("UPDATE commission_responses SET status='withdrawn',revision=revision+1,updated_at=clock_timestamp() WHERE commission_id=$1 AND status='active'",[id]);
  }
  await db.query("UPDATE commissions SET status=$2,claim_user_id=CASE WHEN $3 THEN claim_user_id ELSE NULL END,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",[id,owner?'cancelled':new Date(c.expires_at)<=new Date()?'expired':'open',owner]);
  await event(db,id,user.id,body.action,{completedOrders:Number(c.completed_count)});return {ok:true};
 });}
 async function commissionCheckout(user,id,body,key){
  requireId(id);return checkout(user,body,key,{
   context:{commissionId:id},
   beforeCreate:async(db,good)=>{
    const c=await locked(db,id);
    if(c.owner_id!==user.id)fail('只有发布人可以为委托购买商品',403);
    if(!c.claim_user_id||good.seller_id!==c.claim_user_id)fail('请选择当前接单人上架的商品',409);
    if(c.moderation!=='visible'||effectiveCommission(c)!=='in_progress')fail('委托已结束或已下架',409);
    if(Number(c.completed_count)+Number(c.active_count)>=c.quantity)fail('所需数量已被关联订单占用，请先处理订单',409);
   },
   afterCreate:async(db,order)=>{
    const response=(await db.query("SELECT id FROM commission_responses WHERE commission_id=$1 AND user_id=$2 AND status='active'",[id,order.seller_id])).rows[0];
    if(!response)fail('接单状态已变化',409);
    await db.query('INSERT INTO commission_orders(order_id,commission_id,response_id) VALUES($1,$2,$3)',[order.id,id,response.id]);await event(db,id,user.id,'order-created',{orderId:order.id});
   },
  });
 }
 async function moderation(id,body,actor){
  requireId(id);if(!['approve','hide'].includes(body.action)||typeof body.revision!=='string'||!/^\d{1,18}$/.test(body.revision))fail('审核参数无效');
  const reason=text(body.reason,'审核理由',300,{required:true});return transaction(async db=>{
   const r=await db.query('UPDATE commissions SET moderation=$2,moderation_reason=$3,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 AND revision=$4 RETURNING id',[id,body.action==='approve'?'visible':'hidden',reason,body.revision]);
   if(!r.rowCount)fail('委托已变化，请重新读取',409);await event(db,id,actor,'moderation',{action:body.action,reason});await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'commission-moderation',$2,$3)",[actor,id,{action:body.action,reason}]);return {ok:true};
  });
 }
 return {settings,saveSettings,list,detail,create,claim,respond,action,checkout:commissionCheckout,moderate:moderation};
}
export const commissions=createCommissionService();

