import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
let runBoundedRetention,createDataRetention;try{({runBoundedRetention,createDataRetention}=await import('../../server/src/dataRetention.js'));}catch{}
test('message and profile use the same capsule-aware centered brand as home',()=>{
 for(const page of ['message','my']){const s=fs.readFileSync('pages/'+page+'/index.wxml','utf8');assert.match(s,/top:\{\{navTop\}\}px;height:\{\{navHeight\}\}px;left:\{\{titleInset\}\}px;right:\{\{titleInset\}\}px;.*开源集市/);}
});
test('retention drains capacity batches but stops before new work exceeds time or count',async()=>{
 assert.equal(typeof runBoundedRetention,'function');let n=0;const r=await runBoundedRetention({batch:async()=>{n++;return {deleted:500,atCapacity:true};},now:()=>0});assert.equal(n,10);assert.equal(r.deleted,5000);
 let time=0;const timed=await runBoundedRetention({batch:async()=>{time+=1500;return {deleted:500,atCapacity:true};},now:()=>time});assert.equal(timed.batches,2);assert.equal(timed.stopReason,'time-budget');
});
test('bounded ephemeral cleanup does not delete financial/idempotency records',async()=>{
 assert.equal(typeof createDataRetention,'function');const sql=[];const clean=createDataRetention({transaction:async fn=>fn({query:async q=>{sql.push(q);return {rows:[{locked:true}],rowCount:0};}}),now:()=>0});await clean();
 for(const t of ['sessions','searches','admin_login_attempts','image_deletion_jobs'])assert.ok(sql.some(q=>q.includes('DELETE FROM '+t)));
 assert.ok(sql.filter(q=>q.includes('DELETE FROM')).every(q=>q.includes('LIMIT 500')));assert.ok(sql.filter(q=>q.includes('DELETE FROM')).every(q=>! /\b(ledger|orders|request_keys|platform_audit|income_lots|phone_authorization_codes)\b/.test(q)));
});
