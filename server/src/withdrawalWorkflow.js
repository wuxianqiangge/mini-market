// Manual bookkeeping only: this module never transfers cash or modifies wallets.
export const WITHDRAWAL_STATES=Object.freeze(['pending','processing','unknown','failed','paid','rejected']);
const transitions=Object.freeze({pending:['processing','rejected'],processing:['paid','unknown','failed'],unknown:['paid','failed'],failed:['pending','rejected'],paid:[],rejected:[]});
function invalid(message,status=400){throw Object.assign(new Error(message),{status});}
function text(value,label,max){if(typeof value!=='string' || !value.trim() || value.trim().length>max)invalid(`${label}须为1–${max}字`);return value.trim();}
export function withdrawalDecision(current,action,note,evidence='') {
  if(!WITHDRAWAL_STATES.includes(current) || !WITHDRAWAL_STATES.includes(action))invalid('未知提现处理方式');
  const normalizedNote=text(note,action==='paid'?'真实打款唯一流水号':'处理说明',action==='paid'?200:Infinity);
  const normalizedEvidence=evidence ? text(evidence,'人工核查依据',Infinity) : '';
  if(!transitions[current].includes(action))invalid('提现状态已变化或该处理不允许；结果未知时先人工查证到账结果',409);
  // Unknown results can never be refunded or retried. A confirmed failure,
  // or an unknown result resolved as paid, needs a separate evidence note.
  if(action==='failed' || current==='unknown' || current==='failed') {
    if(!normalizedEvidence)invalid('必须填写人工核查依据；确认失败须明确资金未到账，重新审核须核对原转账记录');
  }
  return {status:action,note:normalizedNote,evidence:normalizedEvidence,payoutReference:action==='paid'?normalizedNote:null};
}
