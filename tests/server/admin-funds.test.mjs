import mockIdentity from '../offline-identity.cjs';
import test from 'node:test';import assert from 'node:assert/strict';
import {validateCorrection,refundEligibility} from '../../server/src/adminFundsPolicy.js';
test('financial correction requires exact amounts, evidence and a stable request id',()=>{
 const body={requestId:mockIdentity.sampleId(1),amountMinor:100,reason:'人工核查纠正记录',evidence:'银行流水核验记录',externalReference:'bank-proof-one',expectedUserCode:'U000001',expectedIncomeMinor:'0',fundingVerified:true};
 assert.equal(validateCorrection(body).amountMinor,100);
 for(const patch of [{amountMinor:0},{amountMinor:1.1},{amountMinor:1000001},{reason:' '},{evidence:''},{evidence:' \n '},{requestId:'abc'},{fundingVerified:false}])assert.throws(()=>validateCorrection({...body,...patch}));
 assert.equal(validateCorrection({...body,reason:'核',evidence:'验'}).reason,'核');
 assert.equal(validateCorrection({...body,reason:'核'.repeat(2000),evidence:'验'.repeat(2000)}).evidence.length,2000);
 assert.equal(validateCorrection({...body,amountMinor:-100,fundingVerified:false}).amountMinor,-100);
});
test('refund eligibility blocks unpaid, unknown, closed and insufficient seller recovery',()=>{
 assert.equal(refundEligibility({status:'PENDING_PAYMENT',price:100},100).canRefund,false);
 assert.equal(refundEligibility({status:'COMPLETED',price:100,paid_at:new Date()},50).shortfallMinor,'50');
 assert.equal(refundEligibility({status:'COMPLETED',price:100,paid_at:new Date()},100).canRefund,true);
 assert.equal(refundEligibility({status:'WAITING_DELIVERY',price:100,paid_at:new Date()},0).canRefund,true);
 assert.equal(refundEligibility({status:'REFUNDING',price:100,paid_at:new Date()},100).canRefund,false);
 assert.equal(refundEligibility({status:'COMPLETED',price:100,paid_at:new Date(),buyer_closed_at:new Date()},100).canRefund,false);
});
