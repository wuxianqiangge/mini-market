const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture(){
 let page;const modals=[],toasts=[],requests=[],storage={};let rejectRequest;
 let profile={userId:'self'},policy={minimum:1000,maximum:20000,dailyMaximum:30000,dailyCount:2,feeBps:1500},wallet={withdrawablePoints:20000,totalPoints:20000,spendablePoints:0,frozenPoints:0};
 const market={isServer:true,getProfile:()=>profile,getWallet:()=>wallet,getWithdrawalPolicy:()=>policy,getPaymentCapabilities:()=>({}),errorToast:error=>toasts.push(error.message),requestWithdrawal:(amount,key)=>{requests.push({amount,key});return new Promise((resolve,reject)=>{rejectRequest=reject;});},syncPayoutAuthorization:async()=>({})};
 vm.runInNewContext(fs.readFileSync('pages/points/index.js','utf8'),{Page:d=>page=d,require:n=>n.endsWith('/homeSharing')?require('../utils/homeSharing'):n.endsWith('/market')?market:n.endsWith('/points')?require('../utils/points'):n.endsWith('/serverPage')?d=>d:n.endsWith('/merchantSubscriptions')?{merchantPromptHandlers:{cancelMerchantPrompt(){}}}:{},wx:{getStorageSync:k=>storage[k],setStorageSync:(k,v)=>storage[k]=v,showModal:v=>modals.push(v),showToast:v=>toasts.push(v.title)}});
 page={...page,payoutVisible:true,data:{...page.data},setData(v){Object.assign(this.data,v);}};
 page.onWithdrawalAmount({detail:{value:'100'}});
 const submit=async(error,beforeError=()=>{})=>{page.submitWithdrawal();const work=modals.at(-1).success({confirm:true});await new Promise(resolve=>setImmediate(resolve));beforeError();rejectRequest(error);await work;return modals.at(-1);};
 return {page,market,modals,toasts,requests,submit,policy,wallet,reject:error=>rejectRequest(error),setProfile:p=>profile=p};
}
const sourceError=(hint=5000)=>Object.assign(Error('收益来源较多，本次申请未提交、未冻结。请减少申请金额后重新确认。'),{status:409,code:'WITHDRAWAL_SOURCE_LIMIT',maxAmountMinor:hint});
test('safe source hint only fills an amount, recalculates fees and requires a fresh confirmation key',async()=>{
 const f=fixture(),modal=await f.submit(sourceError());assert.equal(modal.confirmText,'填入金额');assert.match(modal.content,/未提交|未冻结/);assert.equal(f.toasts.length,0);
 modal.success({confirm:true});assert.equal(f.page.data.withdrawalAmount,'50');assert.equal(f.page.data.withdrawFee,'7.5');assert.equal(f.page.data.withdrawNet,'42.5');assert.equal(f.requests.length,1);
 f.page.submitWithdrawal();assert.equal(f.requests.length,1);assert.equal(f.modals.at(-1).title,'确认提现申请');const work=f.modals.at(-1).success({confirm:true});await Promise.resolve();assert.equal(f.requests[1].amount,5000);assert.notEqual(f.requests[1].key,f.requests[0].key);
 f.reject(Object.assign(sourceError(),{code:'WITHDRAWAL_SOURCE_COMPLEXITY'}));await work;
});
test('cancelling a source amount proposal preserves the original input',async()=>{const f=fixture(),modal=await f.submit(sourceError());modal.success({confirm:false});assert.equal(f.page.data.withdrawalAmount,'100');assert.equal(f.requests.length,1);});
for(const hint of [undefined,0,-1,'5000',1.5,Number.MAX_SAFE_INTEGER+1,10000,20000,999])test('unsafe source hint '+String(hint)+' is explained without an amount action',async()=>{const f=fixture(),error=sourceError();error.maxAmountMinor=hint;const modal=await f.submit(error);assert.equal(modal.showCancel,false);assert.notEqual(modal.confirmText,'填入金额');assert.equal(f.page.data.withdrawalAmount,'100');assert.equal(f.toasts.length,0);});
for(const code of ['WITHDRAWAL_SOURCE_COMPLEXITY','WITHDRAWAL_SOURCE_INVALID'])test(code+' displays the full reason without a truncated toast',async()=>{const f=fixture(),error=Object.assign(sourceError(),{code});const modal=await f.submit(error);assert.ok(modal.content.includes(error.message));assert.equal(modal.showCancel,false);assert.equal(f.toasts.length,0);});
for(const change of ['minimum','maximum','dailyMaximum','wallet','net'])test('a source hint rechecks current '+change+' constraints before filling',async()=>{
 const f=fixture(),modal=await f.submit(sourceError());assert.equal(modal.confirmText,'填入金额');
 if(change==='wallet')f.wallet.withdrawablePoints=4000;else if(change==='net')f.policy.feeBps=10000;else f.policy[change]=change==='minimum'?6000:4000;
 modal.success({confirm:true});assert.equal(f.page.data.withdrawalAmount,'100');assert.equal(f.requests.length,1);
});
for(const change of ['hidden','account'])test('stale source proposals cannot update the input after '+change,async()=>{const f=fixture(),modal=await f.submit(sourceError());if(change==='hidden')f.page.onHide();else f.setProfile({userId:'other'});modal.success({confirm:true});assert.equal(f.page.data.withdrawalAmount,'100');});
test('a hidden withdrawal failure creates no stale modal or UI update',async()=>{
 const f=fixture();let reject;f.market.requestWithdrawal=()=>new Promise((resolve,r)=>reject=r);f.page.submitWithdrawal();const work=f.modals[0].success({confirm:true});await Promise.resolve();f.page.onHide();let writes=0;f.page.setData=()=>writes++;reject(sourceError());await work;assert.equal(f.modals.length,1);assert.equal(f.toasts.length,0);assert.equal(writes,0);
});
for(const automatic of [false,true])test('source hint respects the '+(automatic?'WeChat ten-cent':'one-cent')+' net payout floor',async()=>{
 const f=fixture();f.policy.minimum=1;f.policy.feeBps=automatic?1500:5000;f.page.setData({minimumMinor:1,payoutEnabled:automatic,payoutStatus:'TAKING_EFFECT',feeBps:f.policy.feeBps});
 const modal=await f.submit(sourceError(automatic?11:1));assert.equal(modal.showCancel,false);assert.equal(f.toasts.length,0);
});
for(const constraint of ['minimum','maximum','dailyMaximum','wallet','payout'])test('current '+constraint+' restrictions suppress the initial fill action',async()=>{
 const f=fixture(),modal=await f.submit(sourceError(),()=>{if(constraint==='wallet')f.wallet.withdrawablePoints=4000;else if(constraint==='payout')f.page.setData({payoutEnabled:true,payoutStatus:'disabled'});else f.policy[constraint]=constraint==='minimum'?6000:4000;});assert.equal(modal.showCancel,false);assert.notEqual(modal.confirmText,'填入金额');
});
test('zero amount caps remain unlimited for a source hint',async()=>{const f=fixture();f.policy.maximum=0;f.policy.dailyMaximum=0;const modal=await f.submit(sourceError());assert.equal(modal.confirmText,'填入金额');modal.success({confirm:true});assert.equal(f.page.data.withdrawalAmount,'50');});
