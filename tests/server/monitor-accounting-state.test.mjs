import test from 'node:test';
import assert from 'node:assert/strict';
import {createMonitor} from '../../server/src/monitor.js';

async function financialWarnings(report) {
  const collect=createMonitor({
    query:async()=>({rows:[{jobs:null}]}),
    now:()=>new Date('2026-10-20T10:00:00Z'),
    accounting:async()=>{if(report instanceof Error)throw report;return report;},
    memory:async()=>({totalBytes:1000,availableBytes:800}),load:()=>[0,0,0],
    disk:async()=>({bavail:10n**10n,bsize:1n}),
    backup:async()=>({available:true,ageSeconds:0}),health:async()=>({ok:true}),
    certFile:null,
    command:async()=>({stdout:'ActiveState=active\nResult=success\nExecMainExitTimestamp=Tue 2026-10-20 10:00:00 UTC\n'}),
  });
  return (await collect()).warnings.filter(w=>w.startsWith('financial-'));
}

test('consistent accounts produce no financial warning',async()=>{
  assert.deepEqual(await financialWarnings({ok:true,internalOk:true,hasIssues:false}),[]);
});
test('manual funding review is distinct from a confirmed accounting error',async()=>{
  assert.deepEqual(await financialWarnings({ok:false,internalOk:true,hasIssues:false,sourceReviewRequired:true}),['financial-source-review']);
});
test('confirmed accounting errors take priority over source review',async()=>{
  assert.deepEqual(await financialWarnings({ok:false,internalOk:false,hasIssues:true,sourceReviewRequired:true}),['financial-integrity']);
});
test('missing, stale and running checks are incomplete rather than new accounting errors',async()=>{
  for(const state of [{unavailable:true},{stale:true},{running:true}])
    assert.deepEqual(await financialWarnings({...state,ok:false}),['financial-check-incomplete']);
});
test('a failed financial read cannot fabricate an accounting error',async()=>{
  assert.deepEqual(await financialWarnings(new Error('unavailable')),['financial-check-incomplete']);
});
