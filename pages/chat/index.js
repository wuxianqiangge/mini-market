const market = require('../../utils/market');
const { requireMarketProfile } = require('../../utils/marketAccess');
const { mergeMessages, compareIds, createPoller } = require('../../utils/messageSync');
const definition = {
  data: { userId: '', name: '藏家', avatar: '/static/chat/avatar-demo.png', currentAvatar: '/static/avatar1.png', messages: [], input: '', anchor: 'bottom', hasOlder: false, loadingOlder: false, sendFailed: false, pendingSend: false, sending: false, syncError: '' },
  onLoad(options) {
    this.userId = decodeURIComponent(options.userId || 'demo-seller-1'); this.name = decodeURIComponent(options.name || '示例卖家1');
    this.atBottom = true; wx.setNavigationBarTitle({ title: this.name });
    const profile = market.getProfile();
    this.setData({ userId: this.userId, name: this.name, currentAvatar: (profile && profile.avatarUrl) || this.data.currentAvatar });
    if(market.isServer&&!market.hasSession()){this.setData({needsRegistration:true});return;}
    if (!market.isServer) { this.loadMessages(); return; }
    this.pendingStorageKey = `market_pending_message_${(profile && profile.userId) || 'session'}_${this.userId}`;
    this.pending = wx.getStorageSync(this.pendingStorageKey) || null;
    if (this.pending) this.setData({ input: this.pending.content, pendingSend: true, sendFailed: true });
  },
  onReady() {
    if (wx.createSelectorQuery) wx.createSelectorQuery().in(this).select('.chat-scroll').boundingClientRect(rect => { if (rect) this.scrollHeight = rect.height; }).exec();
  },
  async onShow() {
    clearTimeout(this.entryRetry);const entry=this.entryGeneration=(this.entryGeneration||0)+1;this.visible=true;this.poller?.stop();
    if(market.isServer&&!market.hasSession()){this.showRegistration();return;}
    this.setData({needsRegistration:false});
    if(market.isServer){
      try{await market.refresh({includeCatalog:false,maxAge:5000});}
      catch(error){if(!this.visible||entry!==this.entryGeneration)return;if(this.authenticationRequired(error))return;this.setData({syncError:'连接暂时中断，正在重试…'});this.entryRetry=setTimeout(()=>{if(this.visible&&entry===this.entryGeneration)this.onShow();},Math.min(30000,5000*2**Math.min(this.entryAttempts||0,3)));this.entryAttempts=(this.entryAttempts||0)+1;return;}
      if(!this.visible||entry!==this.entryGeneration)return;
      if(this.authenticationRequired())return;this.entryAttempts=0;
      const profile=market.getProfile(),key=`market_pending_message_${profile?.userId||'session'}_${this.userId}`;
      this.setData({currentAvatar:profile?.avatarUrl||this.data.currentAvatar,syncError:''});
      const wasPending=!!this.pending||this.data.pendingSend;this.pendingStorageKey=key;this.pending=wx.getStorageSync(key)||null;
      if(this.pending)this.setData({input:this.pending.content,pendingSend:true,sendFailed:true,sending:!!this.sending});
      else if(wasPending)this.setData({input:'',pendingSend:false,sendFailed:false,sending:!!this.sending});
    }
    if (!this.userId) return;
    if (!market.isServer) { this.loadMessages(); return; }
    this.resetHistory();
    if (!this.poller) this.poller = createPoller(
      async () => { const epoch=this.historyEpoch;const initial = !this.loaded || Date.now()-(this.fullSyncAt || 0)>=60000; const result = await this.fetchChat(initial ? {} : { after: this.afterId }); return { ...result, initial,epoch }; },
      result => this.applyMessages(result, result.initial), () => market.realtimeConnected?.()?60000:5000, undefined,
      error=>{if(this.authenticationRequired(error))return;if([400,404].includes(error.status)){this.closedPeer=true;this.peerError=error.status===400?'会话编号无效，请返回商品或订单重新联系':'会话对象不存在或无法联系，请返回商品或订单';this.stopRealtimeWatch?.();this.poller.stop();this.setData({messages:[],syncError:this.peerError});return;}if(error.status===410){this.setData({messages:[],name:'已注销用户',avatar:'/static/avatar1.png',input:'',syncError:'对方账号已注销，历史业务请联系管理员'});wx.setNavigationBarTitle({title:'已注销用户'});this.closedPeer=true;this.poller.stop();}else this.setData({syncError:'连接暂时中断，正在重试…'});},
    );
    this.poller.start();
    require('../../utils/realtimePage').watchRealtime(this,event=>{if(event.reset)this.resetHistory();else if(event.kind==='resync')this.fullSyncAt=0;if(['all','resync'].includes(event.kind) || event.kind==='chat' && (!event.peerId || event.peerId===this.userId))this.poller.wake();});
  },
  resetHistory(){this.historyEpoch=(this.historyEpoch || 0)+1;this.loaded=false;this.afterId=null;this.olderCursor=null;this.readId=null;this.setData({messages:[],hasOlder:false});},
  authenticationRequired(error){if(market.isServer&&(error?.status===401||error?.code==='AUTH_REQUIRED'||!market.hasSession())){this.showRegistration();return true;}return false;},
  showRegistration(){this.onHide();this.setData({needsRegistration:true,messages:[],input:'',syncError:''});},
  openRegistration(){wx.navigateTo({url:'/pages/profile/setup'});},
  openCommission(event){const id=event.currentTarget.dataset.commission;if(id)wx.navigateTo({url:'/pages/commissions/detail?id='+encodeURIComponent(id)});},
  onHide() { this.entryGeneration=(this.entryGeneration||0)+1;clearTimeout(this.entryRetry);this.stopRealtimeWatch?.();this.visible = false; if (this.poller) this.poller.stop(); },
  onUnload() { this.onHide(); },
  fetchChat(query) {
    // The history button and poller share one queue, so requests never overlap.
    this.fetchChain = Promise.resolve(this.fetchChain).catch(() => {}).then(() => market.loadChatMessages(this.userId, query));
    return this.fetchChain;
  },
  loadMessages() {
    const chat = market.getChats().find(item => item.userId === this.userId); const profile = market.getProfile();
    const messages = (chat ? chat.messages : []).map((item, index) => ({ ...item, id: String(index + 1) }));
    this.setData({ avatar: (chat && chat.avatar) || this.data.avatar, currentAvatar: (profile && profile.avatarUrl) || this.data.currentAvatar, messages, anchor: `msg-${messages.length}` });
  },
  async applyMessages(page, initial) {
    if (!this.visible || page.epoch!==undefined && page.epoch!==this.historyEpoch) return;
    const retainHistory=initial && page.oldestRetainedId!==undefined && page.oldestRetainedId!==null;
    // The authoritative head may be separated from our last contiguous read by
    // several pages. Keep the cursor until ascending incremental reads fill it.
    const catchUp=retainHistory && this.afterId && page.items.length && compareIds(page.items[page.items.length-1].id,this.afterId)>0;
    const previous=retainHistory?this.data.messages.filter(item=>compareIds(item.id,page.oldestRetainedId)>=0):this.data.messages;
    const messages = initial?(retainHistory?mergeMessages(previous,page.items):page.items):mergeMessages(this.data.messages, page.items);
    if(initial){this.fullSyncAt=Date.now();if(!catchUp)this.afterId=null;}
    if (page.items.length && !catchUp) this.afterId = page.items[page.items.length - 1].id;
    // An empty new conversation has no positive cursor yet.
    this.loaded = !!this.afterId;
    const update = { messages, syncError: '' };
    if(!this.sending&&!this.pending&&this.data.pendingSend)Object.assign(update,{input:'',pendingSend:false,sendFailed:false,sending:false});
    if (initial) { const hasLoadedOlder=retainHistory && previous.length && page.items.length && compareIds(previous[0].id,page.items[0].id)<0;if(!hasLoadedOlder)this.olderCursor = page.nextCursor;update.hasOlder = !!this.olderCursor; }
    if (this.atBottom && page.items.length) update.anchor = `msg-${messages[messages.length - 1].id}`;
    this.setData(update);
    await this.acknowledgeVisible();
    if(catchUp || !initial && page.nextCursor)this.poller?.wake();
  },
  async acknowledgeVisible() {
    if (!market.isServer || !this.visible || !this.atBottom || this.reading) return;
    const seenId = this.afterId || (this.data.messages.length && this.data.messages[this.data.messages.length - 1].id);
    if (!seenId || this.readId === seenId) return;
    this.reading = true;
    try { await market.readChat(this.userId, seenId); this.readId = seenId; }
    catch(error) { if(!this.authenticationRequired(error))this.setData({ syncError: '已读状态同步中…' }); }
    finally { this.reading = false; }
  },
  async loadOlder() {
    if (!market.isServer || !this.olderCursor || this.data.loadingOlder) return;
    this.setData({ loadingOlder: true });
    const first = this.data.messages[0];
    const epoch=this.historyEpoch;
    try {
      const page = await this.fetchChat({ before: this.olderCursor });
      if (!this.visible || epoch!==this.historyEpoch) return;
      this.olderCursor = page.nextCursor;
      this.setData({ messages: mergeMessages(this.data.messages, page.items), hasOlder: !!page.nextCursor, ...(first ? { anchor: `msg-${first.id}` } : {}) });
      this.atBottom = false;
    } catch (error) { this.showError(error); }
    finally { this.setData({ loadingOlder: false }); }
  },
  handleScroll(event) {
    const detail = event.detail;
    if (this.scrollHeight) this.atBottom = detail.scrollHeight - detail.scrollTop - this.scrollHeight < 80;
    if (this.atBottom) this.acknowledgeVisible();
  },
  reachedBottom() { this.atBottom = true; this.acknowledgeVisible(); },
  handleInput(event) { if (!this.pending) this.setData({ input: event.detail.value }); },
  showError(error) { if(this.authenticationRequired(error))return;if (market.errorToast) market.errorToast(error); else wx.showToast({ title: error.message || '发送失败，请重试', icon: 'none' }); },
  async sendMessage() {
    if(this.closedPeer){this.showError(new Error(this.peerError||'对方账号已注销'));return;}
    if(market.isServer&&market.hasSession()&&!market.getProfile()){this.setData({syncError:'账户资料正在恢复，请稍候再发送'});return;}
    if(market.isServer && !requireMarketProfile(`/pages/chat/index?userId=${encodeURIComponent(this.userId)}&name=${encodeURIComponent(this.name)}`))return;
    if(market.isServer){const profile=market.getProfile();this.pendingStorageKey=`market_pending_message_${profile.userId}_${this.userId}`;this.setData({currentAvatar:profile.avatarUrl || this.data.currentAvatar});}
    const content = (this.pending && this.pending.content) || this.data.input.trim(); if (!content || this.sending) return;
    if (content.length > 500) { this.showError(new Error('留言最多500字')); return; }
    this.sending = true; this.setData({ sending: true });
    if (market.isServer && !this.pending) {
      this.pending = { content, key: market.requestKey() };
      wx.setStorageSync(this.pendingStorageKey, this.pending); this.setData({ pendingSend: true });
    }
    const entry=this.entryGeneration,epoch=this.historyEpoch,userId=market.getProfile()?.userId;
    const pending=this.pending,storageKey=this.pendingStorageKey;
    const clearStoredPending=()=>{if(pending&&wx.getStorageSync(storageKey)?.key===pending.key)wx.removeStorageSync(storageKey);};
    const alive=()=>this.visible!==false&&entry===this.entryGeneration&&epoch===this.historyEpoch&&userId===market.getProfile()?.userId;
    try {
      const result = await market.addChatMessage(this.userId, this.name, content, pending && pending.key);
      if (market.isServer) {
        clearStoredPending();if(this.pending===pending)this.pending=null;
        if(!alive())return;
        // Sending does not advance afterId: unseen messages between the last
        // poll and this response must still be fetched next time.
        if (result && result.id) {
          const messages = mergeMessages(this.data.messages, [result]);
          this.setData({ messages, anchor: `msg-${result.id}` }); this.atBottom = true;
        }
      } else this.loadMessages();
      this.setData({ input: '', sendFailed: false, pendingSend: false });
    } catch (error) {
      if(error.status>=400 && error.status<500){clearStoredPending();if(this.pending===pending)this.pending=null;if(!alive())return;this.setData({input:content,pendingSend:false,sendFailed:false});}
      else if(!alive())return;
      else this.setData({ sendFailed: true });
      this.showError(error);
    }
    finally { this.sending = false;if(alive())this.setData({ sending: false });else if(this.visible)this.poller?.wake(); }
  },
};
// Messaging authenticates through its lightweight adapter requests. The generic
// wrapper fetches the complete market snapshot at every page entry.
Page(require('../../utils/homeSharing')('pages/chat/index',market.isServer ? definition : require('../../utils/serverPage')(definition)));
