const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const loaded=import('../server/src/withdrawalWorkflow.js');
test('manual withdrawal transition graph keeps ambiguous transfers frozen',async()=>{
 const {WITHDRAWAL_STATES,withdrawalDecision}=await loaded;
 const allowed=new Set(['pending>processing','pending>rejected','processing>paid','processing>unknown','processing>failed','unknown>paid','unknown>failed','failed>pending','failed>rejected']);
 for(const current of WITHDRAWAL_STATES)for(const next of WITHDRAWAL_STATES){
  if(allowed.has(current+'>'+next))assert.equal(withdrawalDecision(current,next,'真实流水或处理说明','银行核查资金未到账／到账记录').status,next);
  else assert.throws(()=>withdrawalDecision(current,next,'说明','核查依据'),{status:409});
 }
});
test('failure confirmation and recovery require separate manual evidence',async()=>{
 const {withdrawalDecision}=await loaded;
 for(const [current,next] of [['processing','failed'],['unknown','paid'],['unknown','failed'],['failed','pending'],['failed','rejected']]){
  assert.throws(()=>withdrawalDecision(current,next,'说明'),/人工核查依据/);
 }
 assert.equal(withdrawalDecision('processing','unknown','银行响应超时').status,'unknown');
 assert.equal(withdrawalDecision('processing','paid','  TRANSFER-123  ').payoutReference,'TRANSFER-123');
 assert.equal(withdrawalDecision('processing','unknown','无法确认').payoutReference,null);
});
test('notes require content, evidence is not length limited, and unique payout reference remains bounded',async()=>{
 const {withdrawalDecision}=await loaded;
 assert.throws(()=>withdrawalDecision('pending','processing','  '),/处理说明/);
 assert.throws(()=>withdrawalDecision('processing','paid','x'.repeat(201)),/唯一流水号/);
 assert.equal(withdrawalDecision('unknown','paid','TRANSFER','x'.repeat(2000)).evidence.length,2000);
 assert.throws(()=>withdrawalDecision('unknown','paid','TRANSFER',' \n '),/人工核查依据/);
 assert.throws(()=>withdrawalDecision('bogus','pending','说明'),/未知/);
});
test('admin UI offers no refund or retry for unknown transfer outcomes',()=>{
 const context=vm.createContext({});
 const source=fs.readFileSync('server/admin.html','utf8');
 vm.runInContext(source.match(/function withdrawalActions\(status\)\{[^\n]+/)[0],context);
 const actions=status=>Array.from(context.withdrawalActions(status),item=>item[0]);
 assert.deepEqual(actions('unknown'),['paid','failed']);
 assert.deepEqual(actions('failed'),['pending','rejected']);
 assert.deepEqual(actions('processing'),['paid','unknown','failed']);
 assert.deepEqual(actions('paid'),[]);
 assert.match(source,/value="unknown"/);
 assert.match(source,/value="failed"/);
 assert.match(source,/\{ action, note, evidence,reviewToken \}/);
 assert.match(source,/id="loadJobs"/);
});
