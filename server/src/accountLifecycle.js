const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const validVersion=value=>typeof value==='string' && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value)<=9223372036854775807n;
export function validateRestoration(body){
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body?.requestId || ''))fail('恢复申请编号无效，请重新审查');
 if(body.identityVerified!==true || typeof body.reason!=='string' || !body.reason.trim())fail('须核实本人申请，并填写非空恢复说明');
 if(!/^U[0-9]{6,}$/.test(body.expectedUserCode || '') || !validVersion(body.expectedAccountVersion))fail('账号状态已变化，请重新审查',409);
 return {requestId:body.requestId.toLowerCase(),identityVerified:true,reason:body.reason.trim(),expectedUserCode:body.expectedUserCode,expectedAccountVersion:body.expectedAccountVersion};
}
export function checkClosureVersion(expected,current,closed){
 if(!validVersion(expected))fail('请刷新后台并重新审查账号状态',409);
 if(closed && BigInt(current)===BigInt(expected)+1n)return 'alreadyClosed';
 if(!closed && current===expected)return 'apply';
 fail('账号状态已变化，请重新审查，不能重用之前的注销申请',409);
}
