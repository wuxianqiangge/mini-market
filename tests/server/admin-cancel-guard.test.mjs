import test from 'node:test';
import assert from 'node:assert/strict';
import {cancelGuardView, releaseCancelRestriction} from '../../server/src/adminCancelGuard.js';
const policy={cancel_limit:3,cancel_window_minutes:30,cancel_block_minutes:180};
const now=new Date('2026-10-19T00:20:00Z');
const state={consecutive:3,recent_cancels:['2026-10-19T00:00:00Z','2026-10-19T00:05:00Z','2026-10-19T00:10:00Z'],blocked_until:'2026-10-19T03:10:00Z',state_version:'a'.repeat(32)};
test('cancel status distinguishes effective block, expired counts and disabled rules',()=>{
 assert.equal(cancelGuardView(state,policy,now).blocked,true);
 assert.equal(cancelGuardView(state,policy,now).recentCount,3);
 assert.equal(cancelGuardView(state,policy,new Date('2026-10-19T04:00:00Z')).recentCount,0);
 assert.equal(cancelGuardView(state,{...policy,cancel_limit:0},now).blocked,false);
 assert.equal(cancelGuardView(null,policy,now).recentCount,0);
});
function fixture(patch={}){
 const calls=[];
 const db={query:async(sql,args)=>{calls.push({sql,args});if(sql.includes('FROM users'))return {rows:[{public_no:'1',closed_at:null,...patch.user}]};if(sql.includes('FROM purchase_cancel_state'))return {rows:[{...state,...patch.state}]};return {rows:[],rowCount:1};}};
 return {db,calls};
}
const body={expectedUserCode:'U000001',expectedStateVersion:state.state_version,reason:'核实买家误操作后解除'};
test('manual release locks buyer trade, checks reviewed state and audits only cancellation reset',async()=>{
 const f=fixture();await releaseCancelRestriction(f.db,'buyer',body,'admin');
 assert.match(f.calls[0].sql,/advisory_xact_lock/);
 assert.equal(f.calls.filter(c=>c.sql.startsWith('UPDATE purchase_cancel_state')).length,1);
 assert.ok(f.calls.some(c=>c.sql.includes('platform_audit') && c.args[2].reason===body.reason));
 assert.ok(f.calls.every(c=>!c.sql.includes('UPDATE account_restrictions')&&!c.sql.includes('UPDATE wallets')));
});
test('stale release, identity mismatch, closed user and missing reason cannot clear restriction',async()=>{
 for(const [patch,request] of [[{state:{state_version:'b'.repeat(32)}},body],[{}, {...body,expectedUserCode:'U000002'}],[{user:{closed_at:now}},body],[{}, {...body,reason:' \n '}]]){
  const f=fixture(patch);await assert.rejects(releaseCancelRestriction(f.db,'buyer',request,'admin'));
  assert.ok(f.calls.every(c=>!c.sql.startsWith('UPDATE')));
 }
 const f=fixture();await releaseCancelRestriction(f.db,'buyer',{...body,reason:'核'},'admin');assert.ok(f.calls.some(c=>c.sql.startsWith('UPDATE')));
});
