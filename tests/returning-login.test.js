const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture({existing=true,network=false,editing=false}={}){
 let profile=null,definition,restores=0,returned=0,saved=0;
 const market={isServer:true,hasSession:()=>!!profile,getProfile:()=>profile,hasAcceptedLegal:()=>!!profile?.legalAccepted,
  restoreLogin:async()=>{restores++;if(network)throw Error('offline');if(!existing)throw Object.assign(Error('new'),{code:'REGISTRATION_REQUIRED'});profile={nickname:'老用户',avatarUrl:'/static/avatar1.png',legalAccepted:true,publicProfileApproved:true};},
  saveProfile:async()=>{saved++;},errorToast(){}};
 vm.runInNewContext(fs.readFileSync('pages/profile/setup.js','utf8'),{Page:p=>definition=p,wx:{switchTab:()=>returned++,navigateBack:()=>returned++,showToast(){}},require:p=>p.endsWith('/homeSharing')?(route,d)=>d:p.endsWith('/serverPage')?d=>d:p.endsWith('/market')?market:p.endsWith('/identity')?{isNicknameValid:()=>true,canRename:()=>true}:p.endsWith('/legalPolicy')?{version:'v'}:{}});
 const page={...definition,data:{...definition.data},setData(v){Object.assign(this.data,v);}};
 return {page,load:()=>page.onLoad({mode:editing?'edit':undefined}),state:()=>({restores,returned,saved,profile})};
}
test('returning account restores identity instead of showing registration or overwriting profile',async()=>{const f=fixture();await f.load();assert.equal(f.state().restores,1);assert.equal(f.state().returned,1);assert.equal(f.state().saved,0);assert.equal(f.page.data.legalNeeded,false);});
test('a new account remains on separate unchecked registration consents',async()=>{const f=fixture({existing:false});await f.load();assert.equal(f.state().returned,0);assert.equal(f.page.data.legalNeeded,true);assert.equal(f.page.data.serviceAccepted,false);assert.equal(f.page.data.privacyAccepted,false);});
test('network failure does not classify an existing account as new',async()=>{const f=fixture({network:true});await f.load();assert.equal(f.state().returned,0);assert.equal(f.page.data.restoreFailed,true);});
test('editing a restored account stays in edit mode with existing identity',async()=>{const f=fixture({editing:true});await f.load();assert.equal(f.state().returned,0);assert.equal(f.page.data.isEditing,true);assert.equal(f.page.data.nickname,'老用户');});

test('late login recovery cannot navigate after leaving the profile page',async()=>{
 let finish;
 // Delay wx-account restoration through the same page fixture hook.
 const file=fs.readFileSync('pages/profile/setup.js','utf8');let p;let returned=0;
 vm.runInNewContext(file,{Page:d=>p=d,wx:{switchTab:()=>returned++},require:s=>s.endsWith('/homeSharing')?(route,d)=>d:s.endsWith('/serverPage')?d=>d:s.endsWith('/market')?{isServer:true,hasSession:()=>false,restoreLogin:()=>new Promise(r=>finish=r),getProfile:()=>({nickname:'用户'}),hasAcceptedLegal:()=>true}:s.endsWith('/identity')?{isNicknameValid:()=>true,canRename:()=>true}:{}});
 p={...p,data:{...p.data},setData(v){Object.assign(this.data,v);}};const load=p.onLoad();p.onHide?.();finish();await load;assert.equal(returned,0);
});

