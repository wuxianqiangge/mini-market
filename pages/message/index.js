const beijingTime=require('../../utils/beijingTime');
const market = require('../../utils/market');
const { createPoller, compareIds } = require('../../utils/messageSync');
const app = getApp();
const chatSort=(a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||compareIds(b.latest.id,a.latest.id);
function decorate(chat) {
  const latest = chat.latest || (chat.messages && chat.messages[chat.messages.length - 1]) || { content: '', time: 0 };
  return { ...chat, latest: { ...latest, displayTime: latest.time ? beijingTime(latest.time,true) : '' }, unread: chat.unread === undefined ? (chat.messages || []).filter(message => message.from === 1 && !message.read).length : chat.unread };
}
const definition = {
  onImageError(event){require('../../utils/imageFallback').call(this,event);},
  data: { ...require('../../utils/customNavigation')(), chats: [], unread: 0,readAllBusy:false,panel:'orders',notices:[],histories:{},expandedOrder:'',noticeMore:false,orderUnread:0,awaitingDelivery:0,awaitingReceipt:0, hasMore: false, loadingMore: false, syncError: '' },
  async onShow() {
    clearTimeout(this.entryRetry);const entry=this.entryGeneration=(this.entryGeneration||0)+1;this.poller?.stop();
    this.visible = true;this.setData(require('../../utils/customNavigation')());
    if(market.isServer&&!market.hasSession()){this.showRegistration();return;}
    this.setData({needsRegistration:false});
    if(market.isServer){this.noticeExpanded=false;this.noticesCursor=null;this.setData({noticeViewingHistory:false,notices:[],noticeMore:false,histories:{},expandedOrder:''});}
    if(market.isServer){
      try{await market.refresh({includeCatalog:false,maxAge:5000});}
      catch(error){if(!this.visible||entry!==this.entryGeneration)return;if(this.authenticationRequired(error))return;this.setData({syncError:'连接暂时中断，正在重试…'});this.entryRetry=setTimeout(()=>{if(this.visible&&entry===this.entryGeneration)this.onShow();},Math.min(120000,30000*2**Math.min(this.entryAttempts||0,2)));this.entryAttempts=(this.entryAttempts||0)+1;return;}
      if(!this.visible||entry!==this.entryGeneration)return;
      if(this.authenticationRequired())return;this.entryAttempts=0;this.setData({syncError:''});
    }
    if(market.isServer)this.resetConversations();
    if(!this.privacyListener && app.eventBus){this.privacyListener=()=>{this.noticeEpoch=(this.noticeEpoch||0)+1;this.noticeExpanded=false;this.loadingNotices=false;this.historyLoading=false;this.resetConversations();this.setData({chats:[],notices:[],histories:{},noticeViewingHistory:false});this.nextCursor=null;this.noticesCursor=null;if(this.poller){this.poller.stop();this.poller.start();}};app.eventBus.on('privacy-version-change',this.privacyListener);}

    if (!market.isServer) {
      const chats = market.getChats().map(decorate).sort((a, b) => b.latest.time - a.latest.time);
      const unread = chats.reduce((sum, chat) => sum + chat.unread, 0); this.setData({ chats, unread }); app.setUnreadNum(unread); return;
    }
    if (!this.poller) this.poller = createPoller(async()=>{if(this.data.panel==='orders' && market.loadNotifications){await this.refreshNotices();return null;}return this.fetchConversations();}, page => {
      if (!this.visible || !page || page.epoch!==undefined && page.epoch!==this.chatEpoch) return;
      const latest = page.items.map(decorate);
      // Retain loaded older entries, replacing summary data for refreshed peers.
      const ids = new Set(latest.map(chat => chat.userId));
      const chats = (page.nextCursor?[...latest, ...this.data.chats.filter(chat => !ids.has(chat.userId) && (!chat.pinned && (latest.at(-1)?.pinned || compareIds(chat.latest.id,latest.at(-1)?.latest.id)<0)))]:latest).sort(chatSort);
      this.nextCursor = page.nextCursor; this.setData({ chats, unread: page.unread, hasMore: !!page.nextCursor, syncError: '' }); app.setUnreadNum(page.unread);
    }, () => market.realtimeConnected?.()?120000:30000, undefined, error => {if(!this.authenticationRequired(error))this.setData({ syncError: '连接暂时中断，正在重试…' });});
    this.poller.start();
    require('../../utils/realtimePage').watchRealtime(this,event=>{if(event.reset || event.kind==='resync')this.resetConversations();this.poller.wake();});
  },
  authenticationRequired(error){if(market.isServer&&(error?.status===401||error?.code==='AUTH_REQUIRED'||!market.hasSession())){this.showRegistration();return true;}return false;},
  showRegistration(){this.onHide();this.setData({needsRegistration:true,chats:[],notices:[],histories:{},unread:0,orderUnread:0,syncError:''});},
  onHide() { this.entryGeneration=(this.entryGeneration||0)+1;this.loadingNotices=false;this.historyLoading=false;clearTimeout(this.entryRetry);this.stopRealtimeWatch?.();if(this.privacyListener){app.eventBus.off('privacy-version-change',this.privacyListener);this.privacyListener=null;}this.visible = false; if (this.poller) this.poller.stop(); },
  onUnload() { this.onHide(); },
  resetConversations(){this.chatEpoch=(this.chatEpoch || 0)+1;this.chatRefreshAt=Date.now();this.nextCursor=null;this.setData({chats:[],hasMore:false});},
  fetchConversations(cursor) {
    if(!cursor && Date.now()-(this.chatRefreshAt || 0)>=60000)this.resetConversations();
    const epoch=this.chatEpoch;
    this.fetchChain = Promise.resolve(this.fetchChain).catch(() => {}).then(async()=>{const page=await market.loadConversations(cursor);if(!cursor)await this.refreshNotices();return {...page,epoch};});return this.fetchChain;
  },
  async loadMore() {
    if (!market.isServer || !this.nextCursor || this.data.loadingMore) return;
    this.setData({ loadingMore: true });
    try {
      const page = await this.fetchConversations(this.nextCursor);
      if (!this.visible || page.epoch!==this.chatEpoch) return;
      const ids = new Set(this.data.chats.map(chat => chat.userId));
      this.nextCursor = page.nextCursor;
      this.setData({ chats: [...this.data.chats, ...page.items.filter(chat => !ids.has(chat.userId)).map(decorate)], unread: page.unread, hasMore: !!page.nextCursor }); app.setUnreadNum(page.unread);
    } catch (error) { market.errorToast(error); }
    finally { this.setData({ loadingMore: false }); }
  },
  onReachBottom() { return this.data.panel==='orders'?this.loadMoreNotices():this.loadMore(); },
  choosePanel(event){this.setData({panel:event.currentTarget.dataset.panel});if(this.poller){this.poller.stop();this.poller.start();}},
  async refreshNotices(){
    if(!market.loadNotifications)return;
    const generation=this.entryGeneration,epoch=this.noticeEpoch;
    const [page,inbox]=await Promise.all([this.noticeExpanded?null:market.loadNotifications(),market.loadInboxSummary()]);
    if(!this.visible||generation!==this.entryGeneration||epoch!==this.noticeEpoch)return;
    const patch={unread:inbox.chatUnread,orderUnread:inbox.orderUnread,awaitingDelivery:inbox.awaitingDelivery,awaitingReceipt:inbox.awaitingReceipt,syncError:''};
    // Keep the reader's historical range stable. Explicit refresh/re-entry
    // rebuilds the authoritative head and removes withdrawn seller notices.
    if(page&&!this.noticeExpanded){this.noticesCursor=page.nextCursor;Object.assign(patch,{notices:page.items.map(n=>({...n,timeText:beijingTime(n.createdAt)})),noticeMore:!!this.noticesCursor});}
    this.setData(patch);
    app.setInbox?.(inbox);
  },
  refreshNoticeList(){if(!this.visible)return;this.noticeEpoch=(this.noticeEpoch||0)+1;this.noticeExpanded=false;this.loadingNotices=false;this.noticesCursor=null;this.setData({noticeViewingHistory:false,notices:[],noticeMore:false,histories:{},expandedOrder:''});return this.refreshNotices();},
  async loadMoreNotices(){
    if(!market.isServer || !this.noticesCursor || this.loadingNotices)return;
    const generation=this.entryGeneration,epoch=this.noticeEpoch,alive=()=>this.visible&&generation===this.entryGeneration&&epoch===this.noticeEpoch;
    this.loadingNotices=true;
    try{const page=await market.loadNotifications(this.noticesCursor);if(!alive())return;
      const ids=new Set(this.data.notices.map(n=>n.orderId));this.noticesCursor=page.nextCursor;this.noticeExpanded=true;
      this.setData({notices:[...this.data.notices,...page.items.filter(n=>!ids.has(n.orderId)).map(n=>({...n,timeText:beijingTime(n.createdAt)}))],noticeMore:!!page.nextCursor,noticeViewingHistory:true});
    }catch(error){if(alive())market.errorToast(error);}finally{if(alive())this.loadingNotices=false;}
  },
  async openNotice(event){
    const notice=this.data.notices.find(n=>n.id===event.currentTarget.dataset.id);if(!notice)return;
    try{const inbox=await market.readNotificationThread(notice.orderId,notice.id);app.setInbox?.(inbox);this.setData({orderUnread:inbox.orderUnread,notices:this.data.notices.map(n=>n.id===notice.id?{...n,read:true}:n)});}
    catch(error){market.errorToast(error);}
    wx.navigateTo({url:'/pages/orders/index?role='+notice.role+'&orderId='+encodeURIComponent(notice.orderId)});
  },
  async toggleHistory(event){
    const id=event.currentTarget.dataset.order;
    const generation=this.entryGeneration,epoch=this.noticeEpoch,alive=()=>this.visible&&generation===this.entryGeneration&&epoch===this.noticeEpoch;
    if(this.data.expandedOrder===id){this.setData({expandedOrder:''});return;}
    this.setData({expandedOrder:id});
    try{const page=await market.loadNotificationHistory(id);if(!alive())return;this.setData({['histories.'+id]:{...page,items:page.items.map(n=>({...n,timeText:beijingTime(n.createdAt)}))}});}catch(error){if(alive())market.errorToast(error);}
  },
  async moreHistory(event){const id=event.currentTarget.dataset.order,current=this.data.histories[id];if(!current?.nextCursor || this.historyLoading)return;const generation=this.entryGeneration,epoch=this.noticeEpoch,alive=()=>this.visible&&generation===this.entryGeneration&&epoch===this.noticeEpoch;this.historyLoading=true;try{const page=await market.loadNotificationHistory(id,current.nextCursor);if(!alive())return;const ids=new Set(current.items.map(n=>n.id));this.setData({['histories.'+id]:{...page,items:[...current.items,...page.items.filter(n=>!ids.has(n.id)).map(n=>({...n,timeText:beijingTime(n.createdAt)}))]}});}catch(error){if(alive())market.errorToast(error);}finally{if(alive())this.historyLoading=false;}},
  sellerOrders(){wx.navigateTo({url:'/pages/orders/index?role=seller&status=WAITING_DELIVERY'});},
  receiptOrders(){wx.navigateTo({url:'/pages/orders/index?role=buyer&status=DELIVERED'});},
  openChat(event) {
    const { id, name } = event.currentTarget.dataset;
    if (!market.isServer) {
      const chats = market.getChats(); const chat = chats.find(item => item.userId === id);
      if (chat) { chat.messages.forEach(message => { message.read = true; }); market.saveChats(chats); }
      app.setUnreadNum(chats.reduce((sum, item) => sum + item.messages.filter(message => message.from === 1 && !message.read).length, 0));
    }
    wx.navigateTo({ url: `/pages/chat/index?userId=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}` });
  },
  async allNoticesRead(){
    if(!market.isServer||this.readingAll)return;this.readingAll=true;this.setData({readAllBusy:true});
    try{const inbox=await market.readAllNotices();app.setInbox?.(inbox);this.noticeEpoch=(this.noticeEpoch||0)+1;this.noticeExpanded=false;this.setData({notices:[],noticeViewingHistory:false});await this.refreshNotices();}catch(e){market.errorToast(e);}finally{this.readingAll=false;this.setData({readAllBusy:false});}
  },
  swipeStart(e){this.swipeX=e.changedTouches[0].clientX;},
  swipeEnd(e){if(this.swipeX-e.changedTouches[0].clientX>45)this.setData({swipedChat:e.currentTarget.dataset.id});},
  async chatPreference(e){
    if(this.chatChanging)return;const {id,action}=e.currentTarget.dataset;
    if(action==='hide'){const yes=await new Promise(resolve=>wx.showModal({title:'删除这段聊天？',content:'仅从你的消息中移除，不影响对方。新消息仍可收到。',success:r=>resolve(r.confirm),fail:()=>resolve(false)}));if(!yes)return;}
    this.chatChanging=true;
    try{await market.setChatPreference(id,action);this.setData({swipedChat:''});this.resetConversations();this.poller?.wake();}catch(e){market.errorToast(e);}finally{this.chatChanging=false;}
  },
  openOrders() { wx.navigateTo({ url: '/pages/orders/index' }); },
  openRegistration(){wx.navigateTo({url:'/pages/profile/setup'});},
};
Page(require('../../utils/homeSharing')('pages/message/index',market.isServer ? definition : require('../../utils/serverPage')(definition)));



