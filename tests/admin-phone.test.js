const mockIdentity = require('./offline-identity.cjs');
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const crypto=require('node:crypto');
function setup(query=async()=>({rows:[]})){
 const calls=[],key='11'.repeat(32);
 const context=vm.createContext({...crypto,Buffer,process:{env:{PHONE_ENCRYPTION_KEY:key}},transaction:async f=>f({query:async(...args)=>{calls.push(args);return query(...args);}}),fail(message,status=400){throw Object.assign(new Error(message),{status});}});
 vm.runInContext(fs.readFileSync('server/src/phone.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,''),context);
 return {context,calls,key};
}
test('admin phone list decrypts bound numbers, commits one audit without plaintext, and skips unbound users',async()=>{
 const {context,calls,key}=setup(),id=crypto.randomUUID();
 const ciphertext=context.encryptPhone(mockIdentity.fullPhone,id,Buffer.from(key,'hex'));
 const result=await context.adminPhoneNumbers([{id,phone_verified_at:new Date(),phone_ciphertext:ciphertext},{id:crypto.randomUUID()}],'admin:operator');
 assert.equal(result.get(id),mockIdentity.fullPhone);assert.equal(result.size,1);assert.equal(calls.length,1);
 assert.match(calls[0][0],/user-phone-list-viewed/);assert.equal(calls[0][1][1].count,1);
 assert.ok(!JSON.stringify(calls).includes(mockIdentity.localPhone));
});
test('full phone access rejects missing admin identity, corrupt encryption, and audit write failure',async()=>{
 const {context,key}=setup(async()=>{throw Error('audit unavailable');}),id=crypto.randomUUID();
 await assert.rejects(context.adminPhoneNumbers([],undefined),{status:401});
 await assert.rejects(context.adminPhoneNumbers([{id,phone_verified_at:new Date(),phone_ciphertext:'broken'}],'admin'),{status:503});
 const ciphertext=context.encryptPhone(mockIdentity.fullPhone,id,Buffer.from(key,'hex'));
 await assert.rejects(context.adminPhoneNumbers([{id,phone_verified_at:new Date(),phone_ciphertext:ciphertext}],'admin'),/audit unavailable/);
});
test('historical payment audit shows clear order wording while preserving the original audit note',async()=>{
 const original='微信签名通知/查单确认到账，抵扣积分按锁定来源扣除；非钱包充值';
 const context=vm.createContext({requireId:()=>{},pool:{query:async()=>({rows:[{action:'wechat-paid',note:original,actor:'system'}]})},timeText:()=>'',displayCode:()=>''});
 vm.runInContext(fs.readFileSync('server/src/admin.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,''),context);
 const [event]=await context.orderAudit(crypto.randomUUID());assert.equal(event.note,original);assert.match(event.displayNote,/计入本订单/);assert.doesNotMatch(event.displayNote,/充值/);
});
