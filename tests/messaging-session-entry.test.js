const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture(kind,storage={}){
 let profile=null,session=true,finish,fail,started=0,stopped=0,watched=0,fetcher,errorHandler,navigated=0,writes=0;
 const timers=new Map(),market={isServer:true,hasSession:()=>session,getProfile:()=>profile,refresh:options=>{assert.equal(options.includeCatalog,false);assert.equal(options.maxAge,5000);return new Promise((resolve,reject)=>{finish=()=>{profile={userId:'self',nickname:'Self',legalAccepted:true};resolve();};fail=reject;});},errorToast(){}};
 const events=new Map();let definition;const app={eventBus:{on(name,fn){events.set(name,fn);},off(name){events.delete(name);}},setInbox(){}};
 const context={Page:d=>definition=d,getApp:()=>app,Date,setTimeout:(fn,ms)=>{timers.set(1,{fn,ms});return 1;},clearTimeout:id=>timers.delete(id),wx:{getStorageSync:k=>storage[k],setStorageSync:(k,v)=>storage[k]=v,removeStorageSync:k=>delete storage[k],showToast(){},setNavigationBarTitle(){}},require:name=>name.endsWith('/homeSharing')?require('../utils/homeSharing'):name.endsWith('/market')?market:name.endsWith('/customNavigation')?()=>({}):name.endsWith('/marketAccess')?{requireMarketProfile(){if(profile?.nickname)return true;navigated++;return false;}}:name.endsWith('/realtimePage')?{watchRealtime(){watched++;}}:name.endsWith('/messageSync')?{mergeMessages:(a,b)=>a.concat(b),createPoller:(fetch,apply,interval,unused,onError)=>{fetcher=fetch;errorHandler=onError;return {start(){started++;},stop(){stopped++;},wake(){}};}}:name.endsWith('/beijingTime')?()=> '':{}};
 vm.runInNewContext(fs.readFileSync('pages/'+kind+'/index.js','utf8'),context);
 const page={...definition,data:{...definition.data},setData(v){writes++;Object.assign(this.data,v);}};if(kind==='chat')page.onLoad({userId:'peer'});
 return {page,market,timers,storage,privacy:()=>events.get('privacy-version-change')(),finish:()=>finish(),fail:error=>fail(error),state:()=>({started,stopped,watched,navigated,writes}),expire:()=>{session=false;},error:error=>errorHandler(error),fetch:()=>fetcher()};
}
for(const operation of ['refreshNotices','loadMoreNotices','toggleHistory','moreHistory'])for(const reset of ['hide','privacy'])test('old '+operation+' cannot restore notices after '+reset,async()=>{
 const f=fixture('message'),shown=f.page.onShow();f.finish();await shown;let finish;
 f.market.loadNotifications=()=>new Promise(r=>finish=r);f.market.loadInboxSummary=async()=>({});f.market.loadNotificationHistory=()=>new Promise(r=>finish=r);
 f.page.noticesCursor='old-cursor';f.page.setData({histories:{order:{items:[],nextCursor:'old'}},expandedOrder:'',notices:[]});
 const work=f.page[operation]({currentTarget:{dataset:{order:'order'}}});
 if(reset==='privacy')f.privacy();else{f.page.onHide();f.page.visible=true;f.page.setData({notices:[],histories:{}});f.page.noticesCursor=null;}
 finish({items:[{id:'old',orderId:'order',createdAt:1}],nextCursor:'stale'});await work;
 assert.equal(f.page.data.notices.length,0);assert.equal(f.page.noticesCursor,null);assert.equal(Object.keys(f.page.data).some(k=>k.startsWith('histories.')),false);f.page.onHide();
});
for(const status of [400,404])test('chat stops polling for terminal peer error '+status,async()=>{const f=fixture('chat'),work=f.page.onShow();f.finish();await work;const before=f.state().stopped;f.error(Object.assign(Error('bad peer'),{status}));assert.ok(f.state().stopped>before);assert.doesNotMatch(f.page.data.syncError,/正在重试/);assert.match(f.page.data.syncError,/无效|不存在|无法/);});
test('send during cold session hydration waits without opening profile setup',async()=>{
 const f=fixture('chat'),shown=f.page.onShow();f.page.setData({input:'draft'});await f.page.sendMessage();assert.equal(f.state().navigated,0);assert.match(f.page.data.syncError,/加载|恢复/);f.page.onHide();f.finish();await shown;
});
for(const change of ['hide','reset'])test('successful send clears its pending storage but cannot repaint after '+change,async()=>{
 const f=fixture('chat'),shown=f.page.onShow();f.finish();await shown;let sent;
 f.market.requestKey=()=> 'stable';f.market.addChatMessage=()=>new Promise(resolve=>sent=resolve);f.page.setData({input:'hello'});const work=f.page.sendMessage();assert.equal(Object.keys(f.storage).length,1);
 if(change==='hide')f.page.onHide();else f.page.resetHistory();const writes=f.state().writes;
 sent({id:'5',content:'hello'});await work;assert.equal(Object.keys(f.storage).length,0);assert.equal(f.state().writes,writes);assert.equal(f.page.data.messages.length,0);f.page.onHide();
});
for(const outcome of ['success','rejection'])test('old chat '+outcome+' cannot remove another page instance newer pending send',async()=>{
 const storage={},a=fixture('chat',storage);let shown=a.page.onShow();a.finish();await shown;
 let finishOld,rejectOld;a.market.requestKey=()=> 'old-key';a.market.addChatMessage=()=>new Promise((resolve,reject)=>{finishOld=resolve;rejectOld=reject;});a.page.setData({input:'old message'});const old=a.page.sendMessage();a.page.onHide();
 const b=fixture('chat',storage);shown=b.page.onShow();b.finish();await shown;
 b.market.addChatMessage=async()=>({id:'1',content:'old message'});await b.page.sendMessage();
 let finishNew;b.market.requestKey=()=> 'new-key';b.market.addChatMessage=()=>new Promise(resolve=>finishNew=resolve);b.page.setData({input:'new message'});const current=b.page.sendMessage();
 const storageKey='market_pending_message_self_peer';assert.equal(storage[storageKey].key,'new-key');
 if(outcome==='success')finishOld({id:'1',content:'old message'});else rejectOld(Object.assign(Error('rejected'),{status:409}));await old;
 assert.equal(storage[storageKey]?.key,'new-key');assert.equal(b.page.pending.key,'new-key');
 finishNew({id:'2',content:'new message'});await current;assert.equal(storage[storageKey],undefined);b.page.onHide();
});
for(const kind of ['chat','message']){
 test(kind+' hydrates a stored session before starting lightweight polling',async()=>{const f=fixture(kind),work=f.page.onShow();assert.equal(f.state().started,0);f.finish();await work;assert.equal(f.state().started,1);assert.equal(f.state().watched,1);assert.equal(f.page.data.needsRegistration,false);f.page.onHide();});
 test(kind+' cannot start polling when hydration completes after hide',async()=>{const f=fixture(kind),work=f.page.onShow();f.page.onHide();f.finish();await work;assert.equal(f.state().started,0);assert.equal(f.state().watched,0);});
 test(kind+' stops page polling and shows registration on authentication expiry',async()=>{const f=fixture(kind),work=f.page.onShow();f.finish();await work;f.expire();f.error(Object.assign(Error('expired'),{status:401}));assert.equal(f.page.data.needsRegistration,true);assert.ok(f.state().stopped>0);assert.equal(f.page.visible,false);assert.equal(f.timers.size,0);});
 test(kind+' retries a hydration network failure only while visible',async()=>{const f=fixture(kind),work=f.page.onShow();f.fail(Error('offline'));await work;assert.equal(f.page.data.needsRegistration,false);assert.equal(f.state().started,0);assert.equal(f.timers.size,1);f.page.onHide();assert.equal(f.timers.size,0);});
}
