import mockIdentity from '../offline-identity.cjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
let adminSearchPlan,runImageMaintenance;try{({adminSearchPlan}=await import('../../server/src/adminSearch.js'));}catch{}try{({runImageMaintenance}=await import('../../server/src/imageRun.js'));}catch{}
const fields={codes:{U:['u.public_no']},ids:['u.id'],text:['u.nickname']};
test('business codes normalize without Number coercion and compare indexed bigint columns',()=>{
 assert.equal(typeof adminSearchPlan,'function');const v=adminSearchPlan('u0009007199254740993',fields,3);assert.equal(v.value,'9007199254740993');assert.equal(v.sql,'(u.public_no=$3::bigint)');assert.doesNotMatch(v.sql,/lpad|strpos/);
 assert.throws(()=>adminSearchPlan('U9223372036854775808',fields,1),e=>e.status===400);
});
test('UUID is exact while ordinary names and partial internal IDs remain literal text',()=>{
 assert.equal(typeof adminSearchPlan,'function');const id=mockIdentity.sampleId(6);assert.equal(adminSearchPlan(id,fields,1).sql,'(u.id=$1::uuid)');assert.equal(adminSearchPlan(id,fields,1).value,id.toLowerCase());
 const v=adminSearchPlan('%_用户',fields,1);assert.equal(v.value,'%_用户');assert.match(v.sql,/strpos/);assert.doesNotMatch(v.sql,/LIKE/);assert.equal(adminSearchPlan('',fields,1).sql,"$1::text=''");
});
test('order U code resolves user primary key before matching indexed buyer and seller IDs',()=>{
 assert.equal(typeof adminSearchPlan,'function');const v=adminSearchPlan('U000001',{codes:{U:['o.buyer_id','o.seller_id']},references:{U:'users'},ids:['o.id'],text:[]},3);
 assert.match(v.sql,/o.buyer_id=\(SELECT id FROM users WHERE public_no=\$3::bigint\)/);assert.match(v.sql,/o.seller_id=/);assert.equal(v.value,'1');
});
test('maintenance drains bounded batches without repeatedly processing protected images',async()=>{
 assert.equal(typeof runImageMaintenance,'function');let pending=135,cleanupCalls=0;
 const r=await runImageMaintenance({backfill:async()=>({processed:0,failed:0}),cleanup:async({limit})=>{cleanupCalls++;const n=Math.min(limit,pending);pending-=n;return {examined:n,queued:0,protected:n,stageFailed:0,completed:0,retryPending:0,errors:[]};},now:()=>0});
 assert.equal(r.cleanup.examined,100);assert.equal(cleanupCalls,10);assert.equal(pending,35);assert.equal(r.stopReason,'item-limit');
});
test('maintenance respects soft deadline and does not begin another candidate after it',async()=>{
 assert.equal(typeof runImageMaintenance,'function');let time=0,checks=0;
 const r=await runImageMaintenance({backfill:async()=>({processed:0,failed:0}),cleanup:async({shouldContinue})=>{while(shouldContinue()){checks++;time+=3000;}return {examined:checks,queued:0,protected:checks,stageFailed:0,completed:0,retryPending:0,errors:[]};},now:()=>time});
 assert.equal(checks,3);assert.equal(r.stopReason,'time-budget');
});
test('empty maintenance exits immediately and backfill failures remain actionable',async()=>{
 assert.equal(typeof runImageMaintenance,'function');let calls=0;
 const r=await runImageMaintenance({backfill:async()=>({processed:1,failed:1}),cleanup:async()=>{calls++;return {examined:0,completed:0,stageFailed:0,retryPending:0,errors:[]};},now:()=>0});assert.equal(calls,1);assert.equal(r.failed,true);assert.equal(r.stopReason,'caught-up');
});
test('slow legacy variant backfill cannot starve every cleanup batch',async()=>{
 assert.equal(typeof runImageMaintenance,'function');let time=0,calls=0;
 const r=await runImageMaintenance({backfill:async()=>{time=9000;return {processed:1,failed:0};},cleanup:async()=>{calls++;return {examined:10,protected:10,completed:0};},now:()=>time});
 assert.equal(calls,1);assert.equal(r.cleanup.examined,10);assert.equal(r.stopReason,'time-budget');
});
test('image cleanup candidates skip recently examined metadata; per-item budget applies to both stages',()=>{
 const s=fs.readFileSync('server/src/imageCleanup.js','utf8');assert.match(s,/last_cleanup_checked_at IS NULL OR last_cleanup_checked_at<=statement_timestamp\(\)-interval '24 hours'/);assert.ok((s.match(/if\(!shouldContinue\(\)\)break/g)||[]).length>=2);
});
