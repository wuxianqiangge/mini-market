const mockIdentity = require('./offline-identity.cjs');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const id=mockIdentity.sampleId(3);
const searchSource=fs.readFileSync('server/src/adminSearch.js','utf8').replace(/export /g,'');
function setup(respond=()=>({rows:[]})){
 const calls=[];const db={query:async(sql,args)=>{calls.push({sql,args});return respond(sql,args);}};
 const context=vm.createContext({merchantReputations:async()=>new Map(),controls:async()=>({cancel_limit:3,cancel_window_minutes:30,cancel_block_minutes:180}),cancelGuardView:()=>({}),lockMerchantQuota:async()=>{},assertListingCapacity:async()=>{},adminPhoneNumbers:async()=>new Map(),displayCode:(prefix,n)=>n?prefix+String(n).padStart(6,'0'):'',loadImageViews:async()=>new Map(),pool:db,transaction:async action=>action(db),fail(message,status=400){const error=new Error(message);error.status=status;throw error;},requireId(value){if(!/^[a-f0-9-]{36}$/.test(value))throw new Error('invalid id');},timeText:()=> 'time',URLSearchParams});
 vm.runInContext(searchSource,context);vm.runInContext(fs.readFileSync('server/src/operations.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,''),context);
 return {context,calls,db};
}
test('ledger requires a scoped exact identifier and binds optional UUID filters as null',async()=>{
 const {context,calls}=setup();
 await assert.rejects(context.adminLedger(new URLSearchParams()),/完整用户编号/);
 await context.adminLedger(new URLSearchParams({userId:id,page:'2'}));
 assert.deepEqual(Array.from(calls[0].args),[id,null,100]);
 assert.match(calls[0].sql,/\$2::uuid IS NULL/);
});
test('forced unshelving keeps inventory and orders untouched and records the supplied reason',async()=>{
 const {context,calls}=setup(sql=>({rows:sql.startsWith('SELECT seller_id')?[{seller_id:id}]:sql.startsWith('SELECT id,status,stock')?[{id,seller_id:id,status:'on-sale',stock:2}]:[]}));
 await context.adminUnshelf(id,{reason:'核实举报'},'admin');
 assert.equal(calls.length,4);
 assert.deepEqual(Array.from(calls[2].args),[id,'off-shelf','admin-review']);
 assert.doesNotMatch(calls[1].sql,/stock\s*=|orders/i);
 assert.equal(calls[3].args[3].reason,'核实举报');
});
test('restore rejects zero stock; all moderation changes require a reason',async()=>{
 const {context}=setup(()=>({rows:[{id,status:'off-shelf',stock:0}]}));
 await assert.rejects(context.adminUnshelf(id,{action:'on-sale',reason:'审核通过'},'admin'),/无库存/);
 await assert.rejects(context.adminUnshelf(id,{reason:' '},'admin'),/处理理由/);
 await assert.rejects(context.adminRestriction(id,{scope:'trading',active:true,reason:''},'admin'),/处理理由/);
});
test('restricted business is denied while scopes are isolated',async()=>{
 const {context,db,calls}=setup(sql=>({rows:sql.includes('account_restrictions')?[{active:true}]:[{id}]}));
 await assert.rejects(context.assertAccountAllowed(db,id,'withdrawal'),{status:403});
 const restriction=calls.find(c=>c.sql.includes('FROM account_restrictions'));
 assert.deepEqual(Array.from(restriction.args),[id,'withdrawal']);
 assert.ok(calls.some(c=>c.sql.includes('risk_hold')));
 assert.match(calls[0].sql,/FOR NO KEY UPDATE/);
});

test('a held order blocks listing, purchasing and withdrawal before checking manual restrictions',async()=>{
 for(const scope of ['listing','trading','withdrawal']){
  const {context,db,calls}=setup(sql=>sql.includes('FROM orders')?{rows:[{public_no:'12'}],rowCount:1}:{rows:[{id}],rowCount:1});
  await assert.rejects(context.assertAccountAllowed(db,id,scope),e=>e.status===403&&/MM000012/.test(e.message));
  assert.ok(!calls.some(c=>c.sql.includes('FROM account_restrictions')));
 }
});

test('one manual restriction does not block unrelated scopes; closed accounts block every scope',async()=>{
 for(const scope of ['listing','trading','withdrawal']){
  const f=setup((sql,args)=>sql.includes('FROM account_restrictions')?{rows:args[1]==='withdrawal'?[{active:true}]:[]}:{rows:[{id}],rowCount:0});
  if(scope==='withdrawal')await assert.rejects(f.context.assertAccountAllowed(f.db,id,scope),{status:403});else await f.context.assertAccountAllowed(f.db,id,scope);
  const closed=setup(()=>({rows:[{id,closed_at:new Date()}]}));await assert.rejects(closed.context.assertAccountAllowed(closed.db,id,scope),{status:403});assert.equal(closed.calls.length,1);
 }
});
test('user balances are returned as exact strings without exposing login identity',async()=>{
 const {context}=setup(()=>({rows:[{id,nickname:'测试',created_at:new Date(),spendable:'9007199254740993',restrictions:[],openid:'secret'}]}));
 const result=await context.adminUsers(new URLSearchParams({search:'%_'}));
 assert.equal(result.items[0].walletMinor.spendable,'9007199254740993');
 assert.equal(result.items[0].openid,undefined);
});
test('orders bind literal nickname search and preserve server pagination',async()=>{
 const calls=[];const context=vm.createContext({pool:{query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}},fail:message=>{throw new Error(message);},URLSearchParams,orderView:()=>({})});
 vm.runInContext(searchSource,context);
 vm.runInContext(fs.readFileSync('server/src/admin.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,''),context);
 const result=await context.adminOrders(new URLSearchParams({status:'all',search:'%_买家',page:'3'}));
 assert.deepEqual(Array.from(calls[0].args),['all',150,'%_买家','all',null]);
 assert.match(calls[0].sql,/buyer_nickname/);
 assert.match(calls[0].sql,/LIMIT 51/);
 assert.equal(result.page,3);
 await assert.rejects(context.adminOrders(new URLSearchParams({page:'-1'})),/筛选参数/);
});
