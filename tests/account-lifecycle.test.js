const mockIdentity = require('./offline-identity.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
test('restoration requires an immutable request and reviewed account identity',async()=>{
 const {validateRestoration}=await import('../server/src/accountLifecycle.js');
 const body={requestId:mockIdentity.sampleId(5),identityVerified:true,reason:' 已核实本人恢复账号申请 ',expectedUserCode:'U000001',expectedAccountVersion:'1'};
 assert.equal(validateRestoration(body).reason,'已核实本人恢复账号申请');
 for(const patch of [{requestId:''},{identityVerified:false},{reason:''},{reason:' \n '},{expectedUserCode:'wrong'},{expectedAccountVersion:undefined},{expectedAccountVersion:'-1'},{expectedAccountVersion:'01'}])assert.throws(()=>validateRestoration({...body,...patch}));
 assert.equal(validateRestoration({...body,reason:'核实'}).reason,'核实');
 assert.equal(validateRestoration({...body,reason:'核'.repeat(2000)}).reason.length,2000);
});
test('closure snapshots reject missing versions and requests from an earlier account lifecycle',async()=>{
 const {checkClosureVersion}=await import('../server/src/accountLifecycle.js');
 assert.equal(checkClosureVersion('0','0',false),'apply');
 assert.equal(checkClosureVersion('0','1',true),'alreadyClosed');
 assert.throws(()=>checkClosureVersion(undefined,'0',false),{status:409});
 assert.throws(()=>checkClosureVersion('0','2',false),{status:409});
 assert.throws(()=>checkClosureVersion('0','3',true),{status:409});
});
