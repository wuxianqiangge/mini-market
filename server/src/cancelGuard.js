// One small row per buyer; callers hold the existing trade transaction lock.
export const cancelGuardEnabled=p=>p.cancel_limit>0 && p.cancel_window_minutes>0 && p.cancel_block_minutes>0;
export async function lockBuyerTrade(db,userId){
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`trade:${userId}`]);
}
export function nextCancelState(previous,p,now){
 if(!cancelGuardEnabled(p))return previous;
 const time=+new Date(now),expiredBlock=previous?.blocked_until && +new Date(previous.blocked_until)<=time;
 const limit=Math.min(p.cancel_limit,100);
 const recent=(expiredBlock?[]:previous?.recent_cancels || []).filter(value=>{
  const stamp=+new Date(value);return stamp>time-p.cancel_window_minutes*60000 && stamp<=time;
 });
 const recent_cancels=[...recent,now].slice(-limit),consecutive=recent_cancels.length;
 const activeBlock=previous?.blocked_until && +new Date(previous.blocked_until)>time?previous.blocked_until:null;
 return {consecutive,recent_cancels,window_started_at:recent_cancels[0],last_cancel_at:now,
  blocked_until:activeBlock || (consecutive>=limit?new Date(time+p.cancel_block_minutes*60000):null)};
}
export async function assertCancelPurchaseAllowed(db,userId,p){
 if(!cancelGuardEnabled(p))return;
 const {rows}=await db.query('SELECT blocked_until FROM purchase_cancel_state WHERE user_id=$1 AND blocked_until>clock_timestamp()',[userId]);
 if(rows.length){
  const until=new Date(rows[0].blocked_until),retryAt=until.toISOString();
  const recovery=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(until);
  throw Object.assign(new Error(`连续取消未付款订单过多，购买已暂时受限，将于${recovery}（北京时间）恢复`),{status:429,publicCode:'PURCHASE_CANCEL_LIMIT',retryAt});
 }
}
export async function recordBuyerCancellation(db,userId,p){
 if(!cancelGuardEnabled(p))return;
 const {rows}=await db.query('SELECT * FROM purchase_cancel_state WHERE user_id=$1',[userId]);
 const now=(await db.query('SELECT clock_timestamp() now')).rows[0].now;
 const s=nextCancelState(rows[0],p,now);
 await db.query(`INSERT INTO purchase_cancel_state(user_id,consecutive,window_started_at,last_cancel_at,blocked_until,recent_cancels) VALUES($1,$2,$3,$4,$5,$6)
  ON CONFLICT(user_id) DO UPDATE SET consecutive=EXCLUDED.consecutive,window_started_at=EXCLUDED.window_started_at,last_cancel_at=EXCLUDED.last_cancel_at,blocked_until=EXCLUDED.blocked_until,recent_cancels=EXCLUDED.recent_cancels`,[userId,s.consecutive,s.window_started_at,s.last_cancel_at,s.blocked_until,s.recent_cancels]);
}
export async function resetBuyerCancellations(db,userId){
 // Acquire trade lock before wallet locks; do not acquire locks from this helper.
 await db.query("UPDATE purchase_cancel_state SET consecutive=0,window_started_at=NULL,last_cancel_at=NULL,recent_cancels='{}' WHERE user_id=$1",[userId]);
}
