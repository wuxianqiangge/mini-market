import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
function fixture(){
 const source=fs.readFileSync('server/src/wechatOrders.js','utf8'),start=source.includes('const paymentSyncs=')?source.indexOf('const paymentSyncs='):source.indexOf('export async function syncWechat');
 const state={connections:0,releases:[]};const context={Map,Promise,transaction:async action=>{state.connections++;return action({});},lockOrder:async(_db,id)=>({id,status:'PENDING_PAYMENT'}),participant:()=>({role:'buyer'}),queryWechatOrder:()=>new Promise(resolve=>state.releases.push(resolve)),fail:(message,status)=>{throw Object.assign(Error(message),{status});}};
 vm.createContext(context);vm.runInContext(source.slice(start,source.indexOf('export async function closeWechatOrder',start)).replace('export async function','async function'),context);return {...state,state,sync:context.syncWechat};
}
const flush=()=>new Promise(r=>setImmediate(r));
test('concurrent sync of one user/order shares one transaction and one provider query',async()=>{
 const f=fixture(),requests=Array.from({length:10},()=>f.sync({id:'buyer'},'order'));await flush();assert.equal(f.state.connections,1);assert.equal(f.state.releases.length,1);f.state.releases[0]();await Promise.all(requests);
 const fresh=f.sync({id:'buyer'},'order');await flush();assert.equal(f.state.connections,2);f.state.releases[1]();await fresh;
});
test('slow payment sync never occupies more than four shared pool connections',async()=>{
 const f=fixture(),requests=Array.from({length:5},(_,i)=>f.sync({id:'buyer'},'order'+i).then(v=>({v}),e=>({e})));await flush();assert.equal(f.state.connections,4);for(const resolve of f.state.releases)resolve();const results=await Promise.all(requests);assert.equal(results.filter(r=>r.e?.status===503).length,1);
});
