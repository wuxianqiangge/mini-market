const config = require('./marketConfig');
const emptyWallet = () => ({ spendablePoints: 0, frozenPoints: 0, withdrawablePoints: 0, totalPoints: 0 });
let state = { profile: null, wallet: emptyWallet(), listings: [], orders: [], withdrawals: [], chats: [], popularWords: [] };
let goods = [];
let goodDetails=new Map(),goodPending=new Map();
function clearGoodDetails(){goodDetails.clear();goodPending.clear();}
let token='';try{const stored=wx.getStorageSync('mini_session_v1');if(/^[a-f0-9]{64}$/.test(stored))token=stored;}catch{}
let loginPromise;let closureNoticed=false;
let refreshPromise;
let refreshedAt=0;
let authEpoch=0;
let catalogRefreshedAt=0,catalogPending=null,nextGoodsCursor=null;
const CATALOG_PAGE_SIZE=20;
function catalogPath(extra=''){return '/goods?limit=20&compact=1&sort='+(extra?goodsEffectiveSort:goodsSort)+(goodsCategory?'&category='+encodeURIComponent(goodsCategory):'')+extra;}
function invalidateCatalog(){catalogRefreshedAt=0;catalogSequence++;clearGoodDetails();}
let nextGoodsPage = 0;
let hasMoreGoods = true;
let goodsCategory='';
let goodsSort='performance',goodsEffectiveSort='performance';
const searchSortScopes=new Map();
let catalogSequence=0;
let historyCache = new Map();
let cacheVersion = 0;
let serverClockOffset = 0;
let announcementCache=null,announcementPending;
async function loadAnnouncement(){
 if(announcementCache && Date.now()-announcementCache.at<300000)return announcementCache.value;
 if(!announcementPending)announcementPending=request('/home-announcement').then(value=>{announcementCache={at:Date.now(),value};return value;}).finally(()=>{announcementPending=null;});
 return announcementPending;
}

function requestKey() { return `R${Date.now()}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`; }
let purchaseNoticeOpen=false;
let registrationOpening=false;
function errorToast(error) {
 if(error?.code==='LEGAL_CONSENT_REQUIRED'){refreshedAt=0;if(state.profile)state.profile={...state.profile,legalAccepted:false};const pages=typeof getCurrentPages==='function'?getCurrentPages():[];const page=pages[pages.length-1];if(page?.route==='pages/profile/setup')page.setData({legalNeeded:true,serviceAccepted:false,privacyAccepted:false,adultConfirmed:false});}
 if(['AUTH_REQUIRED','LEGAL_CONSENT_REQUIRED'].includes(error?.code)){const pages=typeof getCurrentPages==='function'?getCurrentPages():[];if(pages[pages.length-1]?.route==='pages/profile/setup'){wx.showToast({title:error.message||'请先完成协议确认',icon:'none'});return;}if(!registrationOpening){registrationOpening=true;wx.navigateTo({url:'/pages/profile/setup',complete:()=>{registrationOpening=false;}});}return;}
 if(error?.code==='PURCHASE_CANCEL_LIMIT'){
  if(!purchaseNoticeOpen){purchaseNoticeOpen=true;wx.showModal({title:'暂时无法购买',content:error.message,showCancel:false,complete:()=>{purchaseNoticeOpen=false;}});}return;
 }
 wx.showToast({ title: error.message || '网络连接失败，请重试', icon: 'none' });
}
function request(path, method = 'GET', data, key, binary = false, retryLogin = true) {
  if (!/^https:\/\/[a-zA-Z0-9.-]+$/.test(config.baseUrl)) return Promise.reject(new Error('请先配置服务器 HTTPS 域名'));
  const sentToken=token;
  return new Promise((resolve, reject) => {
    wx.request({ url: `${config.baseUrl}/api${path}`, method, data,
      timeout: 15000,
      header: { 'content-type': binary ? 'application/octet-stream' : 'application/json', ...(token?{Authorization:`Bearer ${token}`} : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data);
        else {
          if(res.data?.code==='ACCOUNT_CLOSED' && token===sentToken){
            wx.removeStorageSync?.('mini_session_v1');
            authEpoch++;catalogSequence++;clearGoodDetails();
            token='';state={profile:null,wallet:emptyWallet(),listings:[],orders:[],withdrawals:[],chats:[],popularWords:[]};goods=[];historyCache=new Map();cacheVersion++;
            if(!closureNoticed){closureNoticed=true;if(typeof getApp==='function'){const app=getApp();app.realtime?.stop();app.unreadSync?.stop();app.setInbox?.({});if(app.globalData)app.globalData.userInfo=null;}if(wx.reLaunch)wx.reLaunch({url:'/pages/profile/closed'});}
          }
          if (res.statusCode === 401 && token===sentToken) {wx.removeStorageSync?.('mini_session_v1');if(typeof getApp==='function'){getApp().realtime?.stop();getApp().unreadSync?.stop();} authEpoch++;clearGoodDetails();refreshedAt=0;catalogRefreshedAt=0;token = ''; state = { profile: null, wallet: emptyWallet(), listings: [], orders: [], withdrawals: [], chats: [], popularWords: [] }; goods = []; historyCache = new Map(); cacheVersion += 1; }
          reject(Object.assign(new Error((res.data && res.data.error) || '服务器请求失败'),{status:res.statusCode,code:res.data?.code,retryAt:res.data?.retryAt,...(Number.isSafeInteger(res.data?.maxAmountMinor)&&res.data.maxAmountMinor>0?{maxAmountMinor:res.data.maxAmountMinor}:{})}));
        }
      }, fail: (error) => reject(new Error(/domain|合法域名/i.test((error && error.errMsg) || '') ? '请在微信小程序后台配置接口合法域名' : '无法连接服务器，请检查网络后重试')),
    });
  }).catch(async error=>{
    if(error.status===401 && path!=='/login' && method==='GET' && retryLogin){
      return request(path,method,data,key,binary,false);
    }
    throw error;
  });
}
async function ensureLogin(){if(token)return;throw Object.assign(Error('请先主动注册或登录'),{code:'AUTH_REQUIRED'});}
async function activeLogin(acceptance,support=false){
 if(loginPromise)return loginPromise;
 loginPromise=(async()=>{const code=await new Promise((resolve,reject)=>wx.login({success:r=>r.code?resolve(r.code):reject(Error('微信登录失败')),fail:()=>reject(Error('微信登录失败'))}));const session=await request('/login','POST',{code,...(support?{purpose:'existing-orders'}:acceptance)});authEpoch++;clearGoodDetails();token=session.token;wx.setStorageSync('mini_session_v1',token);closureNoticed=false;refreshedAt=0;if(refreshPromise){try{await refreshPromise;}catch{}}await refresh({includeCatalog:false});return session;})().finally(()=>{loginPromise=null;});return loginPromise;
}
async function confirmLegal(acceptance){if(!token)return activeLogin(acceptance);await request('/legal/consent','POST',acceptance);refreshedAt=0;await refresh({includeCatalog:false});}
async function withdrawLegal(){await ensureLogin();await request('/legal/withdraw','POST',{});const app=getApp();app.realtime?.stop();app.unreadSync?.stop();app.setInbox?.({});if(app.globalData)app.globalData.userInfo=null;wx.removeStorageSync?.('mini_session_v1');authEpoch++;catalogSequence++;clearGoodDetails();token='';refreshedAt=0;catalogRefreshedAt=0;state={profile:null,wallet:emptyWallet(),listings:[],orders:[],withdrawals:[],chats:[],popularWords:[]};goods=[];historyCache=new Map();cacheVersion++;}
async function refreshCatalog(){
  const sequence=catalogSequence,category=goodsCategory;
  if(catalogPending && catalogPending.sequence===sequence && catalogPending.category===category)return catalogPending.promise;
  const entry={sequence,category,promise:null};
  entry.promise=request(catalogPath()).then(data=>{
    if(closureNoticed || sequence!==catalogSequence || category!==goodsCategory)return;
    goods=data;goodsEffectiveSort=data[0]?.catalogSort||goodsSort;nextGoodsPage=1;nextGoodsCursor=data[data.length-1]?.catalogCursor || null;hasMoreGoods=data.length===CATALOG_PAGE_SIZE;catalogRefreshedAt=Date.now();
  }).finally(()=>{if(catalogPending===entry)catalogPending=null;});catalogPending=entry;return entry.promise;
}
async function refresh({maxAge=0,includeCatalog=true,authRetry=true}={}) {
  if(!token){if(includeCatalog&&!(maxAge>0&&catalogRefreshedAt>0&&Date.now()-catalogRefreshedAt<maxAge))await refreshCatalog();return;}
  const epoch=authEpoch,jobs=[];
  if(refreshPromise)jobs.push(refreshPromise);
  else if(!(maxAge>0 && Date.now()-refreshedAt<maxAge)){
    refreshPromise=(async()=>{
      const snapshot=await request('/snapshot?light=1');if(closureNoticed||epoch!==authEpoch||!token)return;
      state={...snapshot,listings:snapshot.goodsHidden?[]:snapshot.light?state.listings:snapshot.listings,orders:snapshot.light?state.orders:snapshot.orders,withdrawals:snapshot.light?state.withdrawals:snapshot.withdrawals};
      if(snapshot.goodsHidden){catalogSequence++;catalogRefreshedAt=0;goods=[];clearGoodDetails();hasMoreGoods=false;nextGoodsCursor=null;}
      refreshedAt=Date.now();serverClockOffset=snapshot.serverTime-Date.now();historyCache=new Map();cacheVersion++;
      if(snapshot.profile?.legalAccepted&&typeof getApp==='function'){const app=getApp();if(app.isForeground)app.onShow?.({path:app.currentRoute?.()||''});}
    })().finally(()=>{refreshPromise=null;});jobs.push(refreshPromise);
  }
  if(includeCatalog && !(maxAge>0 && catalogRefreshedAt>0 && Date.now()-catalogRefreshedAt<maxAge))jobs.push(refreshCatalog());
  await Promise.all(jobs);
  // Authentication resets both stores; restore every requested scope even if its sibling had already succeeded.
  if(epoch!==authEpoch && authRetry && !closureNoticed)await refresh({includeCatalog,authRetry:false});
}
async function mutate(path, method, body, key) {
  await ensureLogin();
  const result = await request(path, method, body, key);invalidateCatalog();
  // A successful write remains successful even if fetching the new view fails.
  // The next page entry retries refresh; never retry a money operation with a new key automatically.
  try { if (refreshPromise) await refreshPromise; await refresh({includeCatalog:false}); } catch { wx.showToast({ title: '操作已保存，刷新数据暂时失败', icon: 'none' }); }
  return result;
}
async function payOrder(id,paymentChoice){
  const cash=paymentChoice==='WECHAT' || paymentChoice?.method==='WECHAT';
  if(!cash)return mutate(`/orders/${id}/pay`,'POST',{paymentChoice});
  await ensureLogin();
  const body=typeof paymentChoice==='object'?{deduction:paymentChoice.deduction,expectedOffsetMinor:paymentChoice.expectedOffsetMinor}:{};
  let result;try{result=await request(`/orders/${id}/wechat/prepay`,'POST',body);}catch(error){try{await refresh();}catch{}throw error;}
  if(!result.ok)return result;
  let cancelled=false;
  await new Promise(resolve=>wx.requestPayment({...result.payment,
    success:()=>resolve(),fail:error=>{cancelled=/cancel/i.test(error?.errMsg || '');resolve();}}));
  // Client success is never proof of payment. Only the server's signed channel query can confirm it.
  let checked;
  try{checked=await request(`/orders/${id}/wechat/sync`,'POST',{});}catch{checked={ok:false,reason:'pending'};}
  try{if(refreshPromise)await refreshPromise;await refresh();}catch{}
  return checked.ok?checked:{...checked,reason:cancelled && checked.reason==='pending'?'cancelled':checked.reason};
}
async function loadGood(id) {
  const epoch=authEpoch,pending=goodPending.get(id);
  if(pending?.epoch===epoch)return pending.promise;
  const entry={epoch,promise:null};
  entry.promise=(async()=>{
    let good;try{good=await request(`/goods/${encodeURIComponent(id)}`);}catch(error){
      if(epoch!==authEpoch||closureNoticed||goodPending.get(id)!==entry)return null;
      if(error.status!==404)throw error;goodDetails.delete(id);goods=goods.filter(g=>g.id!==id);state.listings=state.listings.filter(g=>g.id!==id);return null;
    }
    if(epoch!==authEpoch||closureNoticed||goodPending.get(id)!==entry)return null;
    goodDetails.delete(id);goodDetails.set(id,good);if(goodDetails.size>100)goodDetails.delete(goodDetails.keys().next().value);
    // Detail reads cannot append or reorder the server-ranked catalog range.
    goods=goods.flatMap(g=>g.id!==id?[g]:good.listingStatus==='on-sale'&&good.stock>0&&(!goodsCategory||good.category===goodsCategory)?[{...g,...good}]:[]);
    const own=state.profile&&good.sellerId===state.profile.userId,index=state.listings.findIndex(g=>g.id===id);
    if(index>=0){if(own)state.listings[index]=good;else state.listings.splice(index,1);}else if(own)state.listings.push(good);
    return good;
  })().finally(()=>{if(goodPending.get(id)===entry)goodPending.delete(id);});
  goodPending.set(id,entry);return entry.promise;
}
async function loadCategory(category='',sort=goodsSort){
 if(category==='全部')category='';const sequence=++catalogSequence;goodsCategory=category;goodsSort=sort;const data=await request(catalogPath());
 if(closureNoticed || sequence!==catalogSequence)return goods;goods=data;goodsEffectiveSort=data[0]?.catalogSort||goodsSort;nextGoodsPage=1;nextGoodsCursor=data[data.length-1]?.catalogCursor || null;hasMoreGoods=data.length===CATALOG_PAGE_SIZE;catalogRefreshedAt=Date.now();return goods;
}
async function loadMoreGoods() {
 if(!hasMoreGoods)return;
 const sequence=catalogSequence;const extra=nextGoodsCursor?'&cursor='+encodeURIComponent(nextGoodsCursor):'&page='+nextGoodsPage;
 let page;try{page=await request(catalogPath(extra));}catch(error){if(error.code==='CATALOG_VERSION_EXPIRED'&&sequence===catalogSequence){await loadCategory(goodsCategory,goodsSort);return;}throw error;}if(closureNoticed || sequence!==catalogSequence)return;
 const ids=new Set(goods.map(g=>g.id));goods.push(...page.filter(g=>!ids.has(g.id)));nextGoodsPage++;nextGoodsCursor=page[page.length-1]?.catalogCursor || null;hasMoreGoods=page.length===CATALOG_PAGE_SIZE;
}
async function uploadImage(filePath) {
  if (typeof filePath === 'string' && filePath.startsWith(`${config.baseUrl}/images/`)) return filePath;
  await ensureLogin();
  filePath=await require('./productImage')(filePath);
  const binary = await new Promise((resolve, reject) => wx.getFileSystemManager().readFile({ filePath, success: (res) => resolve(res.data), fail: () => reject(new Error('读取图片失败，请重新选择')) }));
  if (binary.byteLength >= 50000) throw new Error('图片须小于 50 KB，请重新压缩');
  const image = await request('/images', 'POST', binary, null, true);
  return image.url;
}
async function loadHistory(type, parameters, reset = false, targetCount = 0) {
  const query = Object.entries(parameters).map(([k,v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const key = `${type}?${query}`;
  const current = historyCache.get(key);
  if (!reset && current && !current.nextCursor) return current.items;
  const version = cacheVersion;
  let page = await request(`/my/${key}${!reset && current && current.nextCursor ? `&cursor=${encodeURIComponent(current.nextCursor)}` : ''}`);
  if (page.serverTime) serverClockOffset=page.serverTime-Date.now();
  if (version !== cacheVersion) return historyCache.get(key)?.items || [];
  const items = reset || !current ? [] : current.items;
  const ids = new Set(items.map((item) => item.id));
  const combined = [...items, ...page.items.filter((item) => !ids.has(item.id))];
  while(reset && combined.length<targetCount && page.nextCursor){
    const cursor=page.nextCursor;
    page=await request(`/my/${key}&cursor=${encodeURIComponent(cursor)}`);
    if(version!==cacheVersion)return historyCache.get(key)?.items || [];
    const seen=new Set(combined.map(item=>item.id));combined.push(...page.items.filter(item=>!seen.has(item.id)));
    if(page.nextCursor===cursor)break;
  }
  historyCache.set(key, { items: combined, nextCursor: page.nextCursor });
  return combined;
}
module.exports = {
  commissionRequest:async(path,method='GET',body,key)=>{if(!/^\/commissions(?:[/?]|$)/.test(path))throw new Error('委托接口无效');if(method!=='GET')await ensureLogin();return request(path,method,body,key);},
  hasSession:()=>!!token,hasAcceptedLegal:()=>!!state.profile?.legalAccepted,confirmLegal,withdrawLegal,restoreLogin:()=>activeLogin({purpose:'resume'}),loginForExistingOrders:()=>activeLogin(null,true),
  loadLegalDocument:(kind,version)=>request('/legal/document?kind='+encodeURIComponent(kind)+(version?'&version='+encodeURIComponent(version):'')),
  loadLegalVersions:kind=>request('/legal/versions?kind='+encodeURIComponent(kind)),
  loadMerchant:async(id)=>{return request('/merchants/'+encodeURIComponent(id));},
  loadMerchantReviews:async(id,cursor)=>{return request('/merchants/'+encodeURIComponent(id)+'/reviews'+(cursor?'?cursor='+encodeURIComponent(cursor):''));},
  loadMerchantGoods:async(id,cursor)=>{return request('/merchants/'+encodeURIComponent(id)+'/goods'+(cursor?'?cursor='+encodeURIComponent(cursor):''));},
  reviewEligibility:async(id)=>{await ensureLogin();return request('/orders/'+encodeURIComponent(id)+'/review');},
  submitReview:async(id,body,key)=>{await ensureLogin();return request('/orders/'+encodeURIComponent(id)+'/review','POST',body,key);},
  getMerchantPermission:()=>state.merchantPermission||null,
  loadAnnouncement,
  getBuyerSubscriptionConfig:()=>state.buyerSubscription || {enabled:false,templates:{}},
  getMerchantSubscriptionConfig:()=>state.merchantSubscription || {enabled:false,templates:{}},
  saveMerchantSubscription:async(body,userId=state.profile?.userId)=>{await ensureLogin();if(!userId||userId!==state.profile?.userId||closureNoticed)throw new Error('账号身份已变化，请重新开启提醒');return request('/merchant-subscriptions','POST',body);},
  saveBuyerSubscription:async(body,buyerId=state.profile?.userId)=>{await ensureLogin();if(!buyerId || buyerId!==state.profile?.userId || closureNoticed)throw new Error('账号身份已变化，请重新开启提醒');return request('/buyer-subscriptions','POST',body);},
  isServer: true,isClosed:()=>closureNoticed, refresh,
  realtimeConnected:()=>typeof getApp==='function' && !!getApp().realtime?.isConnected(),
  openRealtime:async()=>{await ensureLogin();if(closureNoticed)throw new Error('账号已注销');if(!/^https:\/\/[a-zA-Z0-9.-]+$/.test(config.baseUrl))throw new Error('接口域名无效');return wx.connectSocket({url:config.baseUrl.replace(/^https:/,'wss:')+'/api/realtime',header:{Authorization:'Bearer '+token},timeout:10000,success(){},fail(){}});},
  bindPhone:body=>mutate('/profile/phone','POST',body),
  getInbox:()=>state.inbox || {},
  loadInboxSummary:async()=>{await ensureLogin();const summary=await request('/inbox-summary');const changed=state.inbox?.privacyVersion!==undefined && state.inbox.privacyVersion!==summary.privacyVersion;state.inbox=summary;if(changed){clearGoodDetails();goods=[];state.listings=[];state.orders=[];state.chats=[];refreshedAt=0;invalidateCatalog();if(typeof getApp==='function')getApp().eventBus?.emit('privacy-version-change');}return summary;},
  loadNotifications:async(before)=>{await ensureLogin();return request('/notification-threads'+(before?'?before='+encodeURIComponent(before):''));},
  loadNotificationHistory:async(id,before)=>{await ensureLogin();return request(`/notification-threads/${encodeURIComponent(id)}/history`+(before?'?before='+encodeURIComponent(before):''));},
  readNotificationThread:async(id,seenId)=>{await ensureLogin();return request(`/notification-threads/${encodeURIComponent(id)}/read`,'POST',{seenId});},
  readNotifications:async(ids)=>{await ensureLogin();return request('/notifications/read','POST',{ids});}, loadGood, loadCategory, loadMoreGoods, errorToast, requestKey, uploadImage,
  respondRefund:(id,body)=>mutate('/orders/'+encodeURIComponent(id)+'/refund-response','POST',body),
  getProfile: () => state.profile,
  getRules: () => state.rules || {},
  getPaymentCapabilities:()=>state.paymentCapabilities || {wechat:false},
  getWithdrawalPolicy:()=>state.withdrawalPolicy || {minimum:1000,maximum:20000,dailyMaximum:30000,dailyCount:2},
  getSupportWechat:()=>state.supportWechat || 'xxxxxxxxx',
  getServerNow: () => Date.now()+serverClockOffset,
  getNotifications: () => state.notifications || [],
  getTradingBalance: (category='怪物') => (state.wallet.tradingPoints ?? state.wallet.withdrawablePoints)/100,
  getCounts: () => state.counts || { listings: 0, selling: 0, unlisted: 0, orders: 0 },
  loadMyListings: async (status, reset) => {
    const items = await loadHistory('listings', { status }, reset);
    const ids = new Set(items.map((item) => item.id));
    state.listings = [...state.listings.filter((item) => !ids.has(item.id)), ...items];
    return items;
  },
  loadOrder:async(id)=>{await ensureLogin();return request(`/orders/${encodeURIComponent(id)}`);},
  loadOrderContext:async(focus,role)=>{await ensureLogin();return request('/my/orders?role='+role+'&status=all&focus='+encodeURIComponent(focus));},
  refreshOrderContext:async(orders,role,status)=>{await ensureLogin();const items=[];for(let i=0;i<orders.length;i+=50){const page=await request('/my/orders?role='+role+'&status='+status+'&ids='+orders.slice(i,i+50).map(o=>o.id).join(','));items.push(...page.items);}const current=new Map(items.map(o=>[o.id,o]));return orders.filter(o=>current.has(o.id)).map(o=>current.get(o.id));},
  loadOrderContextPage:async(role,status,cursor,direction)=>{await ensureLogin();return request('/my/orders?role='+role+'&status='+status+'&cursor='+encodeURIComponent(cursor)+'&direction='+direction);},
  loadMyOrders: async (role, status, reset, targetCount = 0) => {
    const items = await loadHistory('orders', { role, status }, reset, targetCount);
    const ids = new Set(items.map((item) => item.id));
    state.orders = [...state.orders.filter((item) => !ids.has(item.id)), ...items];
    return items;
  },
  loadWithdrawals: (reset) => loadHistory('withdrawals', {}, reset),
  getWallet: () => state.wallet,
  getBalance: () => state.wallet.spendablePoints / 100,
  getSellerEarnings: () => state.wallet.withdrawablePoints / 100,
  getGoods: () => goods,
  getCurrentGoods: (id) => {const good=goodDetails.get(id)||state.listings.find(g=>g.id===id)||goods.find(g=>g.id===id);return good?.listingStatus==='on-sale'&&good.stock>0?good:undefined;},
  getListingById: (id) => goodDetails.get(id) || state.listings.find((g) => g.id === id) || goods.find((g) => g.id === id),
  getMyListings: () => state.listings,
  getOrders: () => state.orders,
  getUserOrders: (id, role) => state.orders.filter((o) => role === 'seller' ? o.sellerId === id : o.buyerId === id),
  getWithdrawals: () => state.withdrawals,
  getChats: () => state.chats,
  getPopularSearches: () => state.popularWords,
  searchPageSize:CATALOG_PAGE_SIZE,
  search: async (q, page = 0, cursor = null,sort='performance') => {
    const scope=JSON.stringify([q,sort]),effective=cursor?(searchSortScopes.get(scope)||sort):sort;
    const path=more=>`/goods?limit=20&compact=1&sort=${more?effective:sort}&q=${encodeURIComponent(q)}${more&&cursor?'&cursor='+encodeURIComponent(cursor):'&page=0'}`;
    let result;try{result=await request(path(!!cursor));}catch(error){if(error.code!=='CATALOG_VERSION_EXPIRED'||!cursor)throw error;result=await request(path(false));result.catalogReset=true;}
    if(!cursor||result.catalogReset){searchSortScopes.set(scope,result[0]?.catalogSort||sort);if(searchSortScopes.size>8)searchSortScopes.delete(searchSortScopes.keys().next().value);}
    if(page===0)state.popularWords=await request('/searches/popular');return result;
  },
  saveProfile: async (body) => mutate('/profile', 'PUT', { ...body, avatarUrl:body.publicProfile&&body.avatarUrl&&!body.avatarUrl.startsWith('/static/')?await uploadImage(body.avatarUrl):'/static/avatar1.png' }),
  addListing: (body, key = requestKey()) => mutate('/goods', 'POST', body, key),
  updateListing: (id, body, key = requestKey()) => mutate(`/goods/${id}`, 'PUT', body, key),
  setListingStatus: (id, status) => mutate(`/goods/${id}/status`, 'PUT', { status }),
  checkoutGood: (goodId, key, expectedPriceMinor) => mutate('/checkout', 'POST', { goodId, expectedPriceMinor }, key),
  shipOrder: (id) => mutate(`/orders/${id}/ship`, 'POST', {}),
  confirmReceipt: (id) => mutate(`/orders/${id}/receipt`, 'POST', {}),
  payOrder,
  cancelOrder: (id) => mutate(`/orders/${id}/cancel`, 'POST', {}),
  requestOrderDispute: (id,kind,reason,disputeRevision) => mutate(`/orders/${id}/dispute`, 'POST', {kind,reason,disputeRevision}),
  deleteOrder: (id) => mutate(`/orders/${id}/hide`, 'POST', {}),
  requestWithdrawal: (amountMinor, key,expectedFeeBps=1500) => mutate('/withdrawals', 'POST', { amountMinor,expectedFeeBps }, key),
  getPayoutAuthorization:()=>request('/payout-authorization'),
  beginPayoutAuthorization:()=>request('/payout-authorization','POST',{}),
  syncPayoutAuthorization:()=>request('/payout-authorization/sync','POST',{}),
  closePayoutAuthorization:()=>request('/payout-authorization/close','POST',{}),
  hideListings:body=>mutate('/my/listings/hide','POST',body),
  loadOwnLedgerEntry:async(id)=>{await ensureLogin();return request('/my/ledger/'+encodeURIComponent(id));},
  loadOwnLedger:async(before)=>{await ensureLogin();return request('/my/ledger'+(before?'?before='+encodeURIComponent(before):''));},
  readAllNotices:async()=>{await ensureLogin();return request('/notifications/read-all','POST',{});},
  setChatPreference:async(id,action)=>{await ensureLogin();return request('/messages/'+encodeURIComponent(id)+'/preference','POST',{action});},
  loadConversations:async(cursor)=>{await ensureLogin();return request(`/messages/conversations${cursor?'?cursor='+encodeURIComponent(cursor):''}`);},
  loadChatMessages:async(id,query={})=>{await ensureLogin();const q=Object.entries(query).filter(([,v])=>v).map(([k,v])=>`${k}=${encodeURIComponent(v)}`).join('&');return request(`/messages/${encodeURIComponent(id)}${q?'?'+q:''}`);},
  addChatMessage:async(userId,name,content,key=requestKey())=>{await ensureLogin();return request('/messages','POST',{userId,content},key);},
  readChat:async(id,seenId)=>{await ensureLogin();return request(`/messages/${encodeURIComponent(id)}/read`,'POST',{seenId});},
  recharge: () => Promise.reject(new Error('平台不提供钱包预充值，请在订单内结算')),
  saveBalance: () => { throw new Error('服务器积分只能通过已核验支付入账'); },
  saveChats: () => { throw new Error('聊天记录由服务器保存'); },
};
