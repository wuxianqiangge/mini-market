const market = require('../../utils/market');
const { requireTradingProfile } = require('../../utils/marketAccess');

Page(require('../../utils/homeSharing')('pages/home/index',require('../../utils/serverPage')({

  async chooseSort(e){const sort=e.currentTarget.dataset.sort;if(sort===this.data.catalogSort)return;this.setData({catalogSort:sort,goods:[]});const sequence=(this.categorySequence||0)+1;this.categorySequence=sequence;await market.loadCategory(this.data.activeCategory,sort);if(sequence===this.categorySequence){this.setData({goods:market.getGoods()});this.prepareTimelineCover?.();}},
  onImageError(event){require('../../utils/imageFallback').call(this,event);},
  data: {isServer:!!market.isServer,catalogSort:'performance', announcement:'',announcementRunning:false,announcementDuration:22,awaitingDelivery:0,awaitingReceipt:0, ...require('../../utils/customNavigation')(), goods: [], categories: ['全部', '怪物', '其他'], activeCategory: '全部', balance: 0 },
  onShow() {
    
    this.homeVisible=true;this.setData({announcementRunning:true});
    if(market.loadAnnouncement)market.loadAnnouncement().then(a=>{if(!this.homeVisible)return;const text=a.endAt && Date.parse(a.endAt)<=Date.now()?'':a.text || '';this.setData({announcement:text,announcementDuration:Math.max(16,Math.ceil((text.length*13+360)/30))});clearTimeout(this.announcementEndTimer);const left=Date.parse(a.endAt)-Date.now();if(left>0 && left<=2147483647)this.announcementEndTimer=setTimeout(()=>{if(this.homeVisible)this.setData({announcement:''});},left);}).catch(()=>{});
    const app=getApp();if(!this.attentionListener){this.attentionListener=inbox=>this.setData({awaitingDelivery:inbox.awaitingDelivery||0,awaitingReceipt:inbox.awaitingReceipt||0});app.eventBus.on('order-attention-change',this.attentionListener);}
    this.attentionListener(market.getInbox?.() || app.globalData || {});
    const all = market.getGoods();
    this.setData({ goods: this.data.activeCategory === '全部' ? all : all.filter((item) => item.category === this.data.activeCategory), balance: market.getBalance() });
  },
  async onReachBottom() {
    if (!market.isServer || this.loadingMore) return;
    this.loadingMore = true;
    try {
      await market.loadMoreGoods();
      const all=market.getGoods();this.setData({goods:all.filter(item=>item.stock>0 && (this.data.activeCategory==='全部' || item.category===this.data.activeCategory))});this.prepareTimelineCover?.();
    } finally { this.loadingMore = false; }
  },
  async chooseCategory(e) { const activeCategory = e.currentTarget.dataset.name;const sequence=(this.categorySequence||0)+1;this.categorySequence=sequence; if(market.isServer){await market.loadCategory(activeCategory);}if(sequence!==this.categorySequence)return;const all = market.getGoods(); this.setData({ activeCategory, goods: activeCategory === '全部' ? all : all.filter((item) => item.category === activeCategory) });this.prepareTimelineCover?.(); },
  showAnnouncement(){if(this.data.announcement)wx.showModal({title:'平台公告',content:this.data.announcement,showCancel:false});},
  onHide(){this.homeVisible=false;clearTimeout(this.announcementEndTimer);this.setData({announcementRunning:false});if(this.attentionListener){getApp().eventBus.off('order-attention-change',this.attentionListener);this.attentionListener=null;}},
  onUnload(){this.onHide();},
  openSellerOrders(){wx.navigateTo({url:'/pages/orders/index?role=seller&status=WAITING_DELIVERY'});},
  openReceiptOrders(){wx.navigateTo({url:'/pages/orders/index?role=buyer&status=DELIVERED'});},
  openSearch() { wx.navigateTo({ url: '/pages/search/index' }); },
  openCommissions(){wx.switchTab({url:'/pages/bounty/index'});},
  openGood(e) { wx.navigateTo({ url: `/pages/goods/index?id=${e.currentTarget.dataset.id}` }); },
  openPoints() { wx.navigateTo({ url: '/pages/points/index' }); },
  goRelease() {
    if (!requireTradingProfile('/pages/release/index')) return;
    wx.navigateTo({ url: '/pages/release/index' });
  },
})));

