import {cancelGuardEnabled, lockBuyerTrade} from './cancelGuard.js';

const beijing = value => value ? new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(value)) : '';
const reject = (message,status=409) => {throw Object.assign(new Error(message),{status});};

export function cancelGuardView(state,policy,now=new Date()) {
 const enabled=cancelGuardEnabled(policy),time=+now;
 const expired=state?.blocked_until && +new Date(state.blocked_until)<=time;
 const recentCount=expired?0:(state?.recent_cancels || []).filter(t=>+new Date(t)>time-policy.cancel_window_minutes*60000 && +new Date(t)<=time).length;
 return {enabled,blocked:!!(enabled && state?.blocked_until && +new Date(state.blocked_until)>time),recentCount,
  limit:policy.cancel_limit,windowMinutes:policy.cancel_window_minutes,blockMinutes:policy.cancel_block_minutes,
  blockedUntilText:beijing(state?.blocked_until),stateVersion:state?.state_version || null,
  canReset:!!state && (state.consecutive>0 || !!state.blocked_until)};
}

// Caller runs a transaction. Same buyer lock as checkout/cancellation/payment;
// clearing this row never changes account restrictions, balances or order history.
export async function releaseCancelRestriction(db,userId,body,actor) {
 if(typeof body?.reason!=='string' || !body.reason.trim() || !/^[a-f0-9]{32}$/.test(body.expectedStateVersion || ''))reject('请填写非空解除原因并刷新用户状态',400);
 await lockBuyerTrade(db,userId);
 const user=(await db.query('SELECT public_no,closed_at FROM users WHERE id=$1 FOR KEY SHARE',[userId])).rows[0];
 if(!user)reject('用户不存在',404);
 if(user.closed_at)reject('已注销账号不能解除购买限制，请先审查账号状态');
 if('U'+String(user.public_no).padStart(6,'0')!==body.expectedUserCode)reject('用户号已变化，请刷新后重试');
 const state=(await db.query('SELECT s.*,md5(row_to_json(s)::text) state_version FROM purchase_cancel_state s WHERE user_id=$1 FOR UPDATE',[userId])).rows[0];
 if(!state || state.state_version!==body.expectedStateVersion)reject('连续取消状态已变化，请刷新用户列表后重新核查');
 if(!state.consecutive && !state.blocked_until)return {ok:true,alreadyReleased:true};
 await db.query("UPDATE purchase_cancel_state SET consecutive=0,window_started_at=NULL,last_cancel_at=NULL,blocked_until=NULL,recent_cancels='{}' WHERE user_id=$1",[userId]);
 await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'purchase-cancel-released',$2,$3)",[actor,userId,{reason:body.reason.trim(),before:{consecutive:state.consecutive,blockedUntil:state.blocked_until},expectedStateVersion:body.expectedStateVersion}]);
 return {ok:true};
}
