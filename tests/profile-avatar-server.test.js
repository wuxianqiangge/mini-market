const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function fixture(){
 let definition;const compressed=[],saved=[];
 const market={isServer:true,getProfile:()=>({nickname:'买家',renameCount:1}),saveProfile:async value=>{saved.push(value);return true;}};
 const modules={'../../shared/legalPolicy':require('../shared/legalPolicy'),'../../utils/market':market,'../../utils/identity':{isNicknameValid:()=>true,canRename:()=>false},'../../utils/imageCompression':{compressLocalImage:async path=>{compressed.push(path);return '/tmp/compressed.jpg';}},'../../utils/marketConfig':{baseUrl:'https://market.example.invalid'},'../../utils/serverPage':value=>value};
 vm.runInNewContext(fs.readFileSync('pages/profile/setup.js','utf8'),{require:path=>path.endsWith('/homeSharing')?require('../utils/homeSharing'):modules[path],Page:value=>{definition=value;},wx:{showToast(){},switchTab(){}}});
 const page={...definition,data:{...definition.data,nickname:'买家',legalNeeded:false,publicProfile:true},setData:patch=>Object.assign(page.data,patch)};
 return {page,compressed,saved};
}
test('WeChat https temporary avatar is compressed before upload',async()=>{
 const {page,compressed,saved}=fixture();page.handleAvatarChoose({detail:{avatarUrl:'https://tmp/avatar.jpg'}});await page.submitProfile();
 assert.deepEqual(compressed,['https://tmp/avatar.jpg']);assert.equal(saved[0].avatarUrl,'/tmp/compressed.jpg');assert.equal(page.data.saving,false);
});
test('saved first-party avatar is reused; avatar choice cannot change during saving',async()=>{
 const {page,compressed,saved}=fixture();page.data.avatarUrl='https://market.example.invalid/images/existing.jpg';page.data.saving=true;page.handleAvatarChoose({detail:{avatarUrl:'/tmp/new.jpg'}});page.data.saving=false;await page.submitProfile();
 assert.equal(compressed.length,0);assert.equal(saved[0].avatarUrl,'https://market.example.invalid/images/existing.jpg');
});
test('default illustration is valid without uploading an unrelated photo',async()=>{
 const {page,saved,compressed}=fixture();await page.submitProfile();assert.equal(saved[0].avatarUrl,'/static/avatar1.png');assert.equal(compressed.length,0);assert.equal(page.data.saving,false);
});
