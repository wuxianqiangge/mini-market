const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function helper(market={}){const module={exports:{}};vm.runInNewContext(fs.readFileSync('utils/commissions.js','utf8'),{module,require:s=>s==='./market'?market:s==='./beijingTime'?v=>String(v):{requireTradingProfile:()=>true},Date,Math,Set,Promise,Error,encodeURIComponent,wx:{}});return module.exports;}
function page(name,api,wx={},market={}){let definition;vm.runInNewContext(fs.readFileSync(name==='hall'?'pages/bounty/index.js':'pages/commissions/'+name+'.js','utf8'),{require:s=>s.endsWith('/commissions')?api:s.endsWith('/market')?market:s.endsWith('/commissionHall')?require('../utils/commissionHall'):s==='./subscriptions'?require('../pages/commissions/subscriptions'):s.endsWith('/homeSharing')?(_route,d)=>d:{},Page:d=>definition=d,wx,Date,Math,Set,Promise,Error,Number,String,encodeURIComponent});return {...definition,data:JSON.parse(JSON.stringify(definition.data)),setData(p){Object.assign(this.data,p);}};}
const commission={id:'public-id',title:'找怪物',type:'monster',typeLabel:'怪物悬赏',status:'open',moderation:'visible',budgetMinor:123,details:{},createdAt:1,expiresAt:Date.now()+3600000};
test('quote placeholder displays employer price without pre-filling an entered quote',()=>{const api=helper({});assert.equal(api.decorate({...commission,budgetMinor:1}).quotePlaceholder,'0.01');assert.equal(api.decorate({...commission,budgetMinor:null}).quotePlaceholder,'面议');});
test('API helper keeps reads public and writes explicit, scoped and keyed',async()=>{
 const calls=[],api=helper({commissionRequest:async(...args)=>{calls.push(args);return {};}});await api.list({type:'other',sort:'expiry'});await api.claim('c',{note:'可以'},'same-key');
 assert.match(calls[0][0],/^\/commissions\?type=other&sort=expiry$/);assert.equal(calls[0][1],'GET');assert.equal(calls[1][0],'/commissions/c/claim');assert.equal(calls[1][3],'same-key');assert.equal(calls.length,2);
});
test('share card uses public summary only, and closed link still resolves to public detail',()=>{
 const api=helper({}),card=api.share({...commission,status:'expired',response:{note:'private'},orders:[{id:'secret'}],token:'private'});
 assert.equal(card.path,'/pages/commissions/detail?id=public-id');assert.match(card.title,/怪物悬赏/);assert.doesNotMatch(JSON.stringify(card),/secret|private/);assert.equal(api.share({...commission,moderation:'hidden'}).path,'/pages/bounty/index');
});
test('late hall response cannot replace a newer type filter',async()=>{
 const api=helper({});let finish;api.list=()=>new Promise(r=>finish=r);const p=page('hall',api);const old=p.onShow();api.list=async()=>({items:[{...commission,id:'new'}],nextCursor:null});await p.chooseType({currentTarget:{dataset:{type:'other'}}});finish({items:[{...commission,id:'old'}],nextCursor:null});await old;assert.deepEqual(Array.from(p.data.items,c=>c.id),['new']);
});

test('hidden hall drops existing cards and suppresses publish and personal entry actions',async()=>{
 const api=helper({});api.list=async()=>({items:[],nextCursor:null,hidden:true});const navigations=[];const p=page('hall',api,{navigateTo:o=>navigations.push(o)});
 await p.onShow();assert.equal(p.data.hidden,true);assert.equal(p.data.items.length,0);p.publish();p.mine();assert.equal(navigations.length,0);
});
test('page re-entry releases old UI work without allowing it to unlock the newer operation',async()=>{
 const p=helper({}).page({data:{}});p.setData=function(v){Object.assign(this.data,v);};p.onShow();let oldDone,newDone;const old=p.work(()=>new Promise(r=>oldDone=r));p.onHide();p.onShow();const current=p.work(()=>new Promise(r=>newDone=r));oldDone();await old;assert.equal(p.data.busy,true);newDone();await current;assert.equal(p.data.busy,false);
});
test('returning to a commission page releases a stale subscription spinner',()=>{const p=helper({}).page({data:{reminderBusy:true}});p.setData=function(v){Object.assign(this.data,v);};p.onHide();p.onShow();assert.equal(p.data.reminderBusy,false);});
test('claim spanning hide and revisit does not overwrite the newer visit',async()=>{
 const api=helper({});let finish;api.auth=async()=>true;api.claim=()=>new Promise(r=>finish=r);api.detail=async()=>({...commission,id:'stale'});const p=page('detail',api,{showToast(){}});p.live=true;p.generation=1;p.id='public-id';p.setData({note:'我来',quote:''});const work=p.claim();await new Promise(resolve=>setImmediate(resolve));p.onHide();p.onShow=helper({}).page({data:{}}).onShow;p.onShow();p.setData({c:{...commission,id:'new-view'}});finish({ok:true});await work;assert.equal(p.data.c.id,'new-view');
});

test('repeated current hall filters do not issue duplicate reads',async()=>{
 const api=helper({});let reads=0;api.list=async()=>{reads++;return {items:[],nextCursor:null};};const p=page('hall',api);await p.onShow();await p.chooseType({currentTarget:{dataset:{type:'all'}}});await p.chooseSort({currentTarget:{dataset:{sort:'latest'}}});assert.equal(reads,1);
});
test('publish success remains committed when navigation fails and cannot publish again',async()=>{
 const api=helper({});let writes=0;api.auth=async()=>true;api.create=async()=>{writes++;return {id:'saved'};};const p=page('publish',api,{redirectTo:o=>o.fail?.()});p.live=true;p.generation=1;p.setData({title:'需求',description:'说明'});await p.publish();await p.publish();assert.equal(writes,1);assert.equal(p.data.publishedId,'saved');
});
test('publishing redirects to the saved detail and requests the reminder prompt',async()=>{
 const api=helper({});let target;api.auth=async()=>true;api.create=async()=>({id:'saved'});const p=page('publish',api,{redirectTo:o=>target=o.url});p.live=true;p.generation=1;p.setData({reminderTemplate:'configured',title:'需求',description:'说明'});await p.publish();assert.equal(target,'/pages/commissions/detail?id=saved&remind=1');
});
test('post-publish reminder prompt is limited to owner and unopened authorization',async()=>{
 for(const [isOwner,remaining,expected]of [[true,0,true],[true,1,false],[false,0,false]]){
  const api=helper({});api.detail=async()=>({...commission,isOwner,reminder:{configured:true,remaining}});const p=page('detail',api);p.onLoad({id:'id',remind:'1'});await p.onShow();assert.equal(!!p.data.reminderPrompt,expected);
 }
});
test('successful claim cannot be resubmitted when the following detail read fails',async()=>{
 const api=helper({});let writes=0;api.auth=async()=>true;api.claim=async()=>{writes++;return {ok:true};};api.detail=async()=>{throw Error('offline');};const p=page('detail',api,{showToast(){}});p.live=true;p.generation=1;p.id='id';p.setData({claimForm:true,c:{...commission,canClaim:true},note:'可以接'});await p.claim();assert.equal(p.data.claimForm,false);assert.equal(p.data.c.canClaim,false);assert.match(p.data.error,/已保存/);await p.claim();assert.equal(writes,1);
});
test('claim dialog close dismisses the form but cannot cancel a submission in progress',()=>{
 const p=page('detail',helper({}));p.setData({claimForm:true,busy:false});p.closeForm();assert.equal(p.data.claimForm,false);p.setData({claimForm:true,busy:true});p.closeForm();assert.equal(p.data.claimForm,true);
 assert.match(fs.readFileSync('pages/commissions/detail.wxml','utf8'),/class="bounty-dialog-close"[^>]*bindtap="closeForm"[^>]*disabled="\{\{busy\}\}"[^>]*aria-label="关闭接单弹窗"/);
});
test('closing a commission regenerates its public timeline status cover',async()=>{
 const api=helper({});let prepared=0;api.action=async()=>{};api.detail=async()=>({...commission,status:'cancelled'});const p=page('detail',api,{showModal:o=>o.success({confirm:true})});p.live=true;p.generation=1;p.id='id';p.prepareTimelineCover=()=>prepared++;await p.action({currentTarget:{dataset:{action:'cancel'}}});assert.equal(prepared,1);assert.equal(p.data.c.status,'cancelled');
});
test('browse-goods shortcut loads existing goods then scrolls, without repainting a hidden page',async()=>{
 for(const hidden of [false,true]){let done,scrolled=0;const p=page('detail',helper({}),{pageScrollTo:o=>{assert.equal(o.selector,'#commission-goods');scrolled++;}});p.live=true;p.generation=1;p.setData({c:{canBuy:true}});p.loadGoods=()=>new Promise(r=>done=r);const work=p.browseGoods();if(hidden)p.onHide();done();await work;assert.equal(scrolled,hidden?0:1);}
});
test('expired session in my commissions offers login instead of trapping the user behind an error',async()=>{
 const api=helper({}),market={hasSession:()=>true,refresh:async()=>{throw Object.assign(Error('expired'),{status:401});}};api.list=async()=>{throw Object.assign(Error('expired'),{status:401});};const p=page('mine',api,{},market);await p.onShow();assert.equal(p.data.needsRegistration,true);assert.equal(p.data.items.length,0);
});
test('successful withdrawal of a claim cannot leave old action buttons after detail read fails',async()=>{
 const api=helper({});api.action=async()=>({ok:true});api.detail=async()=>{throw Error('offline');};const p=page('detail',api,{showModal:o=>o.success({confirm:true})});p.live=true;p.generation=1;p.id='id';p.setData({c:{...commission,canWithdraw:true}});await p.action({currentTarget:{dataset:{action:'withdraw'}}});assert.equal(p.data.c,null);assert.match(p.data.error,/已保存/);
});
test('a new claim starts with the employer default instead of an old edited quote',async()=>{const api=helper({});api.auth=async()=>true;const p=page('detail',api);p.live=true;p.generation=1;p.setData({quote:'99.00',note:'旧说明'});await p.showClaim();assert.equal(p.data.quote,'');assert.equal(p.data.editing,false);});



