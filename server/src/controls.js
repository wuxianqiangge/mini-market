import { transaction } from './db.js';
import { fail } from './security.js';
import { defaults } from './riskPolicy.js';
export async function controls(db,{lock=false}={}){return {...defaults,...(await db.query('SELECT settings FROM platform_controls WHERE id=1'+(lock?' FOR SHARE':''))).rows[0].settings};}
function validateControls(body){
  const next={};
  for(const [key,value] of Object.entries(defaults)){
    const input=body[key];
    if(typeof value==='boolean'){if(typeof input!=='boolean')fail('开关值无效');}
    else if(typeof value==='number'){if(!Number.isSafeInteger(input) || input<0 || input>10000000)fail('风控参数无效');}
    else if(typeof input!=='string' || input.length>100 || /[\r\n]/.test(input))fail('管理员微信号无效');
    next[key]=input;
  }
  if(next.withdraw_fee_bps>5000)fail('提现手续费须在0%至50%之间');
  if(next.cancel_limit>100 || next.cancel_window_minutes>10080 || next.cancel_block_minutes>10080)fail('连续取消限制次数最多100次，窗口和禁购时长最多10080分钟');
  if(next.new_user_days>365 || next.cooling_days>30 || (next.withdraw_max>0 && next.withdraw_min>next.withdraw_max) || (next.withdraw_daily_max>0 && next.withdraw_min>next.withdraw_daily_max) || (next.withdraw_max>0 && next.withdraw_daily_max>0 && next.withdraw_max>next.withdraw_daily_max) || (next.new_trade_max>0 && next.trade_max>0 && next.new_trade_max>next.trade_max))fail('参数范围或关系无效');
  return next;
}
export async function saveControls(body,actor,{requireExpected=false}={}){
  const next=validateControls(body);
  return transaction(async db=>{
    if(requireExpected || body.expected){
      const {rows}=await db.query('SELECT settings FROM platform_controls WHERE id=1 FOR UPDATE');
      const current={...defaults,...rows[0].settings};
      if(!body.expected || Object.keys(defaults).some(key=>body.expected[key]!==current[key]))fail('平台设置已变化，请重新读取后确认保存',409);
    }
    await db.query('UPDATE platform_controls SET settings=$1,updated_at=now() WHERE id=1',[next]);await db.query('INSERT INTO platform_audit(actor,action,details) VALUES($1,$2,$3)',[actor,'controls-updated',next]);return next;
  });
}

export async function emergencyResume(body,actor){
  if(body.confirm!==true || typeof body.reason!=='string' || !body.reason.trim())fail('请确认恢复并填写非空原因');
  return transaction(async db=>{
    const {rows}=await db.query('SELECT settings FROM platform_controls WHERE id=1 FOR UPDATE');
    const current={...defaults,...rows[0].settings};
    if(!body.expected || ['orders_open','withdrawals_open','settlements_open'].some(key=>body.expected[key]!==current[key]))fail('业务状态已变化，请重新读取后确认恢复',409);
    const next={...current,orders_open:true,withdrawals_open:true,settlements_open:true};
    await db.query('UPDATE platform_controls SET settings=$1,updated_at=now() WHERE id=1',[next]);
    await db.query('INSERT INTO platform_audit(actor,action,details) VALUES($1,$2,$3)',[actor,'emergency-resume',{reason:body.reason.trim(),before:{orders_open:current.orders_open,withdrawals_open:current.withdrawals_open,settlements_open:current.settlements_open},after:{orders_open:true,withdrawals_open:true,settlements_open:true}}]);
    return next;
  });
}

export async function emergencyPause(body,actor){
  if(body.confirm!==true || typeof body.reason!=='string' || !body.reason.trim())fail('请确认暂停并填写非空原因');
  return transaction(async db=>{
    const {rows}=await db.query('SELECT settings FROM platform_controls WHERE id=1 FOR UPDATE');
    const next={...defaults,...rows[0].settings,orders_open:false,withdrawals_open:false,settlements_open:false};
    await db.query('UPDATE platform_controls SET settings=$1,updated_at=now() WHERE id=1',[next]);
    await db.query('INSERT INTO platform_audit(actor,action,details) VALUES($1,$2,$3)',[actor,'emergency-pause',{reason:body.reason.trim(),orders_open:false,withdrawals_open:false,settlements_open:false}]);
    return next;
  });
}

const controlGroups={payout_auto_enabled:['payout_auto_enabled'],new_user_days:['new_user_days','new_trade_max','trade_max','new_daily_max'],withdraw_min:['withdraw_min','withdraw_max','withdraw_daily_max','withdraw_daily_count','withdraw_fee_bps','cooling_days'],cancel_limit:['cancel_limit','cancel_window_minutes','cancel_block_minutes'],pair_limit:['pair_limit','reciprocal_limit','support_wechat'],orders_open:['orders_open','withdrawals_open','settlements_open']};
export async function saveControlGroup(body,actor){
 const keys=controlGroups[body.group];if(!keys||!body.values||Object.keys(body.values).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(body.values,k)))fail('设置分组无效');
 return transaction(async db=>{
  const current={...defaults,...(await db.query('SELECT settings FROM platform_controls WHERE id=1 FOR UPDATE')).rows[0].settings};
  if(!body.expected||keys.some(k=>body.expected[k]!==current[k]))fail('这组设置已被修改，请重新读取',409);
  const next=validateControls({...current,...body.values});
  await db.query('UPDATE platform_controls SET settings=$1,updated_at=now() WHERE id=1',[next]);
  await db.query('INSERT INTO platform_audit(actor,action,details) VALUES($1,$2,$3)',[actor,'controls-updated',{group:body.group,before:Object.fromEntries(keys.map(k=>[k,current[k]])),after:body.values}]);return next;
 });
}
