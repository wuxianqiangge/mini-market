const test = require('node:test');
const assert = require('node:assert/strict');
function chatPage(market) {
  market.hasSession=()=>!!market.getProfile?.();
  const marketPath = require.resolve('../utils/market'); const saved = require.cache[marketPath];
  const accessPath=require.resolve('../utils/marketAccess'),savedAccess=require.cache[accessPath];delete require.cache[accessPath];
  require.cache[marketPath] = { id: marketPath, filename: marketPath, loaded: true, exports: market };
  const storage = {};
  global.wx = { setNavigationBarTitle() {}, getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; }, removeStorageSync: key => { delete storage[key]; }, showToast() {}, nextTick: cb => cb() };
  let definition; global.Page = value => { definition = value; };
  delete require.cache[require.resolve('../pages/chat/index')]; require('../pages/chat/index');
  if(savedAccess)require.cache[accessPath]=savedAccess;else delete require.cache[accessPath];
  if (saved) require.cache[marketPath] = saved; else delete require.cache[marketPath];
  return { ...definition, data: { ...definition.data }, setData(value) { this.data = { ...this.data, ...value }; } };
}
test('ambiguous send failure retries the same persisted request key and content', async () => {
  const requests = []; let attempts = 0;
  const page = chatPage({ isServer: true, getProfile: () => ({ userId: 'self', nickname: 'Self' }), requestKey: () => 'stable-request-key', errorToast() {}, addChatMessage: async (peer, name, content, key) => { requests.push({ content, key }); if (++attempts === 1) throw new Error('offline'); return { id: '1', content, from: 0, time: 1 }; } });
  page.onLoad({ userId: 'peer', name: 'Peer' }); page.setData({ input: 'hello' });
  await page.sendMessage(); assert.equal(page.data.input, 'hello'); assert.equal(page.data.sendFailed, true);
  await page.sendMessage(); assert.deepEqual(requests, [{ content: 'hello', key: 'stable-request-key' }, { content: 'hello', key: 'stable-request-key' }]);
  assert.equal(page.data.input, ''); assert.equal(page.data.messages.length, 1);
});
test('incremental updates preserve scroll anchor and acknowledge only displayed IDs', async () => {
  const reads = [];
  const page = chatPage({ isServer: true, getProfile: () => null, readChat: async (...args) => { reads.push(args); } });
  page.onLoad({ userId: 'peer' }); page.visible = true; page.atBottom = false;
  page.setData({ anchor: 'msg-1', messages: [{ id: '1', from: 0, content: 'old', time: 1 }] });
  await page.applyMessages({ items: [{ id: '2', from: 1, content: 'new', time: 2 }], nextCursor: null }, false);
  assert.equal(page.data.anchor, 'msg-1'); assert.equal(reads.length, 0);
  page.atBottom = true; await page.acknowledgeVisible(); assert.deepEqual(reads, [['peer', '2']]);
});

test('reconnected chat drains further cursor pages without waiting for the fallback interval',async()=>{
 const page=chatPage({isServer:true,getProfile:()=>null});let wakes=0;
 page.onLoad({userId:'peer'});page.visible=true;page.atBottom=false;page.poller={wake(){wakes++;}};
 await page.applyMessages({items:[{id:'20',from:1,content:'backlog',time:1}],nextCursor:'20'},false);
 assert.equal(wakes,1);assert.equal(page.afterId,'20');
});
test('authoritative head refresh drains a multi-page middle gap without acknowledging unseen messages',async()=>{
 const reads=[],queries=[];let wakes=0;
 const messages=(from,to)=>Array.from({length:to-from+1},(_,i)=>({id:String(from+i),from:1,content:'message '+(from+i)}));
 const page=chatPage({isServer:true,getProfile:()=>null,readChat:async(peer,id)=>reads.push(id),loadChatMessages:async(peer,query)=>{queries.push(query.after);const from=Number(query.after)+1,to=Math.min(from+19,100);return {items:messages(from,to),nextCursor:to<100?String(to):null};}});
 page.onLoad({userId:'peer'});page.visible=true;page.atBottom=true;page.afterId='10';page.loaded=true;page.olderCursor='1';page.setData({messages:messages(1,10)});page.poller={wake(){wakes++;}};
 await page.applyMessages({items:messages(81,100),nextCursor:'81',oldestRetainedId:'1'},true);
 assert.equal(page.afterId,'10');assert.deepEqual(reads,['10']);assert.equal(wakes,1);
 while(page.afterId!=='100'){
  const result=await page.fetchChat({after:page.afterId});await page.applyMessages(result,false);
 }
 assert.deepEqual(queries,['10','30','50','70','90']);assert.deepEqual(reads,['10','30','50','70','90','100']);
 assert.equal(page.data.messages.length,100);assert.equal(page.olderCursor,'1');assert.equal(wakes,5);
});
test('sending a newer message does not skip messages waiting in the next poll', async () => {
  const page = chatPage({ isServer: true, getProfile: () => ({ userId: 'self', nickname: 'Self' }), requestKey: () => 'stable-key', addChatMessage: async () => ({ id: '30', from: 0, content: 'sent', time: 1 }) });
  page.onLoad({ userId: 'peer' }); page.afterId = '10'; page.setData({ input: 'sent', messages: [{ id: '10', content: 'old', time: 1 }] });
  await page.sendMessage(); assert.equal(page.afterId, '10'); assert.equal(page.data.messages.at(-1).id, '30');
});
test('conversation order uses persisted ID despite skewed transaction timestamps', async () => {
  const marketPath = require.resolve('../utils/market'); const saved = require.cache[marketPath];
  require.cache[marketPath] = { id: marketPath, filename: marketPath, loaded: true, exports: { isServer: true, hasSession:()=>true,refresh:async()=>{}, loadConversations: async () => ({ items: [{ userId: 'new', latest: { id: '11', content: 'new', time: 1000 }, unread: 0 }, { userId: 'old', latest: { id: '10', content: 'old', time: 2000 }, unread: 0 }], unread: 0, nextCursor: null }) } };
  let definition; global.Page = value => { definition = value; }; global.getApp = () => ({ setUnreadNum() {} });
  delete require.cache[require.resolve('../pages/message/index')]; require('../pages/message/index');
  if (saved) require.cache[marketPath] = saved; else delete require.cache[marketPath];
  const page = { ...definition, data: { ...definition.data }, setData(value) { this.data = { ...this.data, ...value }; } };
  page.onShow(); await new Promise(resolve => setImmediate(resolve)); page.onHide();
  assert.deepEqual(page.data.chats.map(chat => chat.userId), ['new', 'old']);
});


test('new events update the existing order card instead of creating duplicate cards',async()=>{
 const marketPath=require.resolve('../utils/market'),saved=require.cache[marketPath];let latest='10';
 const market={isServer:true,loadNotifications:async()=>({items:[{id:latest,orderId:'same-order',content:'latest',createdAt:1}],nextCursor:null}),loadInboxSummary:async()=>({chatUnread:0,orderUnread:1,awaitingDelivery:0,awaitingReceipt:0})};
 require.cache[marketPath]={id:marketPath,filename:marketPath,loaded:true,exports:market};let definition;global.Page=v=>definition=v;global.getApp=()=>({setInbox(){}});global.wx={};delete require.cache[require.resolve('../pages/message/index')];require('../pages/message/index');
 if(saved)require.cache[marketPath]=saved;else delete require.cache[marketPath];
 const page={...definition,visible:true,data:{...definition.data},setData(v){Object.assign(this.data,v);}};await page.refreshNotices();latest='20';await page.refreshNotices();assert.equal(page.data.notices.length,1);assert.equal(page.data.notices[0].id,'20');
});

test('authoritative chat reload removes old cached history',async()=>{
 const page=chatPage({isServer:true,getProfile:()=>null});page.onLoad({userId:'peer'});page.visible=true;page.atBottom=false;page.setData({messages:[{id:'1',content:'expired'}]});
 await page.applyMessages({items:[],nextCursor:null},true);assert.deepEqual(page.data.messages,[]);
});

test('terminal expired retry releases composer and keeps text editable',async()=>{
 const page=chatPage({isServer:true,getProfile:()=>({userId:'self',nickname:'Self'}),requestKey:()=> 'new-key',addChatMessage:async()=>{throw Object.assign(new Error('expired'),{status:410});}});page.onLoad({userId:'peer'});page.pending={content:'old draft',key:'expired-key'};page.setData({pendingSend:true});await page.sendMessage();assert.equal(page.pending,null);assert.equal(page.data.pendingSend,false);assert.equal(page.data.input,'old draft');page.handleInput({detail:{value:'new draft'}});assert.equal(page.data.input,'new draft');
});

test('chat response from before a retention reset cannot restore deleted messages',async()=>{
 const page=chatPage({isServer:true,getProfile:()=>null});page.onLoad({userId:'peer'});page.visible=true;page.resetHistory();const old=page.historyEpoch;page.resetHistory();await page.applyMessages({items:[{id:'1',content:'expired'}],epoch:old,nextCursor:null},true);assert.deepEqual(page.data.messages,[]);
});

