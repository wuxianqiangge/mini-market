import mockIdentity from '../offline-identity.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {allocate,reserveWechatIncome} from '../../server/src/settlements.js';
const user=mockIdentity.sampleId(1),reference=mockIdentity.sampleId(2);
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture(count=10000){
 const lots=Array.from({length:count},(_,i)=>({id:id(i+1),user_id:user,source_reference:id(i+1),source_kind:'sale-completed',remaining:'10',held:false,unlock_at:new Date('2026-01-01T00:00:00Z'),cursor_unlock_at:'2026-01-01 00:00:00+00',reserved:0,ownReserved:0})),reads=[],writes=[],allocations=[],holds=[];
 const db={query:async(sql,args)=>{
  if(sql.startsWith('SELECT l.*')){
   const bounded=sql.includes('LIMIT '),limit=bounded?args.at(-1):Infinity,cursor=bounded&&args.length===6?args[4]:null;
   const rows=lots.map(l=>({...l,free:Number(l.remaining)-l.reserved-(args[1]==='purchase'?0:l.ownReserved)})).filter(l=>!l.held&&Number(l.remaining)>0&&l.free>0&&(!cursor||l.id>cursor)).slice(0,limit);reads.push({sql,args,rows:rows.length});return {rows};
  }
  writes.push({sql,args});
  if(sql.startsWith('UPDATE income_lots')){const ids=Array.isArray(args[0])?args[0]:[args[0]],amounts=Array.isArray(args[1])?args[1]:[args[1]];for(let i=0;i<ids.length;i++){const l=lots.find(l=>l.id===ids[i]);l.remaining=String(Number(l.remaining)-Number(amounts[i]));}return {rows:ids.map(id=>({id})),rowCount:ids.length};}
  if(sql.startsWith('INSERT INTO fund_allocations')){if(Array.isArray(args[0]))args[0].forEach((id,i)=>allocations.push({id,amount:Number(args[1][i])}));else allocations.push({id:args[1],amount:args[4]});}
  if(sql.startsWith('INSERT INTO wechat_income_holds')){if(Array.isArray(args[0]))args[0].forEach((id,i)=>holds.push({id,amount:Number(args[1][i])}));else holds.push({id:args[1],amount:args[3]});}
  return {rows:[],rowCount:1};
 }};return {db,lots,reads,writes,allocations,holds};
}
test('a small allocation from ten thousand lots reads and locks at most one small page',async()=>{const f=fixture();const roots=await allocate(f.db,user,1,'purchase',reference);assert.ok(f.reads[0].rows<=32);assert.equal(f.reads.length,1);assert.equal(roots.length,1);assert.equal(roots[0].amount,1);assert.equal(f.lots[0].remaining,'9');assert.equal(f.lots[1].remaining,'10');});
test('stable same-date keyset pages skip zero and occupied lots without losing funds',async()=>{const f=fixture(100);f.lots[2].remaining='0';f.lots[3].reserved=10;f.lots[4].reserved=7;const roots=await allocate(f.db,user,650,'withdrawal',reference);assert.equal(roots.reduce((n,r)=>n+r.amount,0),650);assert.ok(f.reads.length>=3);assert.ok(f.reads.every(r=>r.rows<=32));assert.equal(new Set(roots.map(r=>r.id)).size,roots.length);assert.equal(roots.find(r=>r.id===id(5)).amount,3);assert.equal(f.allocations.reduce((n,a)=>n+a.amount,0),650);assert.ok(f.writes.length<=2*Math.ceil(roots.length/32));assert.equal(f.lots[3].remaining,'10');});
test('validation receives complete actual roots before any lot or allocation writes',async()=>{const f=fixture(40);await assert.rejects(allocate(f.db,user,350,'withdrawal',reference,{validate:async roots=>{assert.equal(f.writes.length,0);assert.equal(roots.reduce((n,r)=>n+r.amount,0),350);assert.equal(roots[0].source_kind,'sale-completed');throw Error('source review failed');}}),/source review failed/);assert.equal(f.writes.length,0);});
test('the 200-source limit rejects before writes and returns a safe smaller amount',async()=>{const f=fixture(201);await assert.rejects(allocate(f.db,user,2001,'withdrawal',reference,{maxLots:200}),e=>{assert.equal(e.status,409);assert.equal(e.publicCode,'WITHDRAWAL_SOURCE_LIMIT');assert.equal(e.maxAmountMinor,2000);return true;});assert.equal(f.writes.length,0);});
test('insufficient funds never partially mutate selected lots',async()=>{const f=fixture(2);await assert.rejects(allocate(f.db,user,21,'purchase',reference),{status:409});assert.equal(f.writes.length,0);});
test('reserve uses small keyset pages and bulk holds without reducing remaining',async()=>{const f=fixture(100);f.lots[0].ownReserved=10;f.lots[1].reserved=8;const roots=await reserveWechatIncome(f.db,user,reference,400);assert.ok(f.reads.every(r=>r.rows<=32));assert.equal(roots.reduce((n,r)=>n+r.amount,0),400);assert.equal(f.holds.reduce((n,r)=>n+r.amount,0),400);assert.ok(f.writes.length<=Math.ceil(roots.length/32));assert.ok(f.lots.every(l=>l.remaining==='10'));assert.equal(roots.find(l=>l.id===id(1)),undefined);assert.equal(roots.find(l=>l.id===id(2)).amount,2);});
test('purchase allocation may consume only its own existing hold exclusion',async()=>{const f=fixture(1);f.lots[0].ownReserved=7;f.lots[0].reserved=2;assert.equal((await allocate(f.db,user,8,'purchase',reference))[0].amount,8);});
