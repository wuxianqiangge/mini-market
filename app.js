// app.js
import createBus from './utils/eventBus';

App({
  onLaunch() {
    this.globalData.unreadNum = 0;
  },
  onShow(options = {}) {
    this.isForeground=true;
    // Loading market here keeps App registration independent of wx storage and
    // login APIs. Each request authenticates through the lightweight adapter.
    const market = require('./utils/market');
    if (!market.isServer || market.isClosed?.() || !market.hasSession?.() || !market.hasAcceptedLegal?.()) {this.unreadSync?.stop();this.realtime?.stop();return;}
    this.foregroundRoute = options.path || '';
    if (!this.unreadSync) this.unreadSync = require('./utils/unreadSync').createUnreadSync({
      getMarket: () => market,
      getRoute: () => {
        const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
        return (pages.length && pages[pages.length - 1].route) || this.foregroundRoute;
      },
      setUnread: unread => this.setUnreadNum(unread),
      setInbox: inbox => this.setInbox(inbox),
    });
    this.unreadSync.start();
    if(market.openRealtime){
      if(!this.realtime){
        this.realtime=require('./utils/realtimeSync').createRealtimeSync({
          connect:()=>market.openRealtime(),
          onState:connected=>{if(this.isForeground){if(!connected)this.unreadSync?.wake();this.eventBus.emit('realtime-state',connected);}},
          onChange:event=>{
            this.unreadSync?.wake();this.eventBus.emit('realtime-change',event);
            const route=this.currentRoute();
            if(['chat','orders','all'].includes(event.kind) && !['pages/chat/index','pages/message/index'].includes(route) && Date.now()-(this.lastRealtimeNotice || 0)>30000){
              this.lastRealtimeNotice=Date.now();
              wx.showToast({title:event.kind==='orders'?'订单有新进展，请查看消息':'收到新消息，请查看消息',icon:'none',duration:1800});
            }
          },
        });
        if(wx.onNetworkStatusChange)wx.onNetworkStatusChange(({isConnected})=>this.realtime.networkChanged(isConnected));
      }
      this.realtime.start();
    }
  },
  onHide() {
    this.isForeground=false;
    if (this.unreadSync) this.unreadSync.stop();
    if (this.realtime) this.realtime.stop();
  },
  currentRoute(){const pages=typeof getCurrentPages==='function'?getCurrentPages():[];return (pages.length && pages[pages.length-1].route) || this.foregroundRoute;},
  globalData: {
    userInfo: null,
    unreadNum: 0,chatUnreadNum:0,orderUnreadNum:0,awaitingDelivery:0,awaitingReceipt:0, // 未读消息数量
    socket: null, // SocketTask 对象
  },

  eventBus: createBus(),

  setInbox(inbox) {
    Object.assign(this.globalData,{chatUnreadNum:inbox.chatUnread||0,orderUnreadNum:inbox.orderUnread||0,awaitingDelivery:inbox.awaitingDelivery||0,awaitingReceipt:inbox.awaitingReceipt||0});
    this.emitUnread();this.eventBus.emit('order-attention-change',inbox);
  },
  emitUnread(){const n=(this.globalData.chatUnreadNum||0)+(this.globalData.orderUnreadNum||0);this.globalData.unreadNum=n;this.eventBus.emit('unread-num-change',n);},
  setUnreadNum(unreadNum) {
    this.globalData.chatUnreadNum = Number(unreadNum)||0;
    this.emitUnread();
  },
});
