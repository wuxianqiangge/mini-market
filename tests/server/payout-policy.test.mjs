import test from 'node:test';import assert from 'node:assert/strict';
import {payoutConfiguration,payoutActions,checkPayoutAmount,payoutResultMatches} from '../../server/src/payoutPolicy.js';
import * as policy from '../../server/src/payoutPolicy.js';

test('same-bill recovery includes NOT_FOUND and honors three Beijing calendar days, distinct from the query window',()=>{
 const created_at='2026-10-20T17:43:40Z',a={status:'unknown',error_code:'NOT_FOUND',created_at};
 assert.equal(policy.canResumePayout(a,Date.parse('2026-10-21T07:00:00Z')),true);
 assert.equal(policy.canResumePayout({...a,error_code:'RESOURCE_NOT_EXISTS'},Date.parse('2026-10-21T07:00:00Z')),true);
 assert.equal(policy.canResumePayout({...a,error_code:'RESULT_UNKNOWN'},Date.parse('2026-10-21T07:00:00Z')),false);
 assert.equal(policy.canResumePayout(a,Date.parse('2026-10-23T15:59:59Z')),true);
 assert.equal(policy.canResumePayout(a,Date.parse('2026-10-23T16:00:00Z')),false);
 assert.equal(policy.canResumePayout({...a,status:'SUCCESS'},Date.parse('2026-10-21T07:00:00Z')),false);
 assert.equal(policy.canResumePayout({...a,created_at:'invalid'}),false);
});
test('payout defaults remain disabled and amounts use minor units',()=>{const c=payoutConfiguration({});assert.equal(c.enabled,false);assert.equal(c.singleMaxMinor,20000);assert.equal(c.userDayMaxMinor,20000);assert.equal(c.merchantDayMaxMinor,500000);assert.equal(checkPayoutAmount(20000,c),null);assert.ok(checkPayoutAmount(20001,c));assert.ok(checkPayoutAmount(0,c));});
test('unknown or in-flight payouts only allow querying and successful ones never allow manual settlement',()=>{assert.deepEqual(payoutActions({channel:'wechat',status:'unknown'}),['query']);assert.deepEqual(payoutActions({channel:'wechat',status:'processing'}),['query']);assert.deepEqual(payoutActions({channel:'wechat',status:'pending'}),['approve','reject']);assert.deepEqual(payoutActions({channel:'wechat',status:'failed'}),['retry','reject']);assert.deepEqual(payoutActions({channel:'wechat',status:'paid'}),[]);});
test('enabled requires explicitly confirmed scene and invalid limits fail closed',()=>{assert.equal(payoutConfiguration({WECHAT_PAYOUT_ENABLED:'true'}).enabled,false);assert.equal(payoutConfiguration({WECHAT_PAYOUT_ENABLED:'true',WECHAT_PAYOUT_SCENE_CONFIRMED:'true'}).enabled,true);assert.throws(()=>payoutConfiguration({WECHAT_PAYOUT_SINGLE_MAX_MINOR:'0'}));});
test('once the provider bill is assigned, a different provider bill is a conflict',()=>{const a={merchant_id:'m',appid:'a',out_bill_no:'P1',net:10,openid:'o',transfer_bill_no:'T1'},r={mch_id:'m',appid:'a',out_bill_no:'P1',transfer_amount:10,transfer_bill_no:'T2',openid:'o'};assert.equal(payoutResultMatches(r,a),false);});
test('WeChat net amount must meet its 0.10 yuan channel minimum',()=>{const c=payoutConfiguration({});assert.match(checkPayoutAmount(9,c),/0\.10/);assert.equal(checkPayoutAmount(10,c),null);});

test('balance rejection pauses checking, missing query preserves it, but a later send timeout invalidates it',()=>{
 assert.deepEqual(policy.payoutErrorRecovery('', 'NOT_ENOUGH','send'),{code:'NOT_ENOUGH',manualActionRequired:true});
 assert.deepEqual(policy.payoutErrorRecovery('NOT_ENOUGH','NOT_FOUND','query'),{code:'NOT_ENOUGH',manualActionRequired:true});
 assert.deepEqual(policy.payoutErrorRecovery('NOT_ENOUGH',undefined,'query'),{code:'NOT_ENOUGH',manualActionRequired:true});
 assert.deepEqual(policy.payoutErrorRecovery('NOT_ENOUGH','SYSTEM_ERROR','query'),{code:'NOT_ENOUGH',manualActionRequired:true});
 assert.deepEqual(policy.payoutErrorRecovery('NOT_ENOUGH',undefined,'send'),{code:'RESULT_UNKNOWN',manualActionRequired:false});
 assert.deepEqual(policy.payoutErrorRecovery('NOT_ENOUGH','SYSTEM_ERROR','send'),{code:'SYSTEM_ERROR',manualActionRequired:false});
});
