const market = require('../../utils/market');
const { requireTradingProfile } = require('../../utils/marketAccess');
const { canRename,hasMarketProfile } = require('../../utils/identity');
Page(require('../../utils/homeSharing')('pages/my/index',require('../../utils/serverPage')({
  data: { awaitingDelivery:0,awaitingReceipt:0,phoneMasked:'', ...require('../../utils/customNavigation')(), balance: 0, sellerEarnings: 0, userCode:'',goodsCount: 0, orderCount: 0, nickname: '尚未设置昵称', avatarUrl: '/static/avatar1.png', canChangeName: false, settings: [{label:'我的委托',note:'管理发布的悬赏与接单提醒',icon:'✦',url:'/pages/commissions/mine'},{label:'我的接单',note:'查看参与过的委托与交易',icon:'▤',url:'/pages/commissions/mine?scope=claims'},{ label: '收益中心', note: '交易收益、余额与提现', icon: '✦', url: '/pages/points/index' }, { label: '我的订单', note: '发货、收货与交易记录', icon: '▣', url: '/pages/orders/index' }, { label: '我发布的', note: '查看、编辑已发布藏品', icon: '▤', url: '/pages/my/listings/index' }, { label: '出售怪物', note: '成为集市里的卖家', icon: '＋', url: '/pages/release/index' },{label:'官方服务号',note:'平台公告与客服',icon:'◉',url:'/pages/official/index'},{label:'交易与隐私说明',note:'规则、通知与联系管理员',icon:'ⓘ',url:'/pages/setting/index'}] },
  onShow() {
    const app=getApp();if(!this.attentionListener){this.attentionListener=inbox=>this.setData({awaitingDelivery:inbox.awaitingDelivery||0,awaitingReceipt:inbox.awaitingReceipt||0});app.eventBus.on('order-attention-change',this.attentionListener);}
    this.attentionListener(market.getInbox?.() || app.globalData || {});
    const profile = market.getProfile()||{};
    const goods = market.getMyListings(profile.userId);
    const orders = [...market.getUserOrders(profile.userId, 'buyer'), ...market.getUserOrders(profile.userId, 'seller')];
    const counts = market.isServer ? market.getCounts() : { listings: goods.length, orders: orders.length };
    this.setData({
      nickname: hasMarketProfile(profile)?profile.nickname:'点击完善资料',userCode:profile.userCode || '',phoneMasked:profile.phoneMasked || '未绑定手机号',
      avatarUrl: profile.avatarThumb || profile.avatarUrl || '/static/avatar1.png',
      canChangeName: canRename(profile),
      balance: market.getBalance(),
      sellerEarnings: Number((market.getWallet().withdrawablePoints/100).toFixed(2)),
      goodsCount: counts.listings,
      orderCount: counts.orders,
    });
  },
  onHide(){if(this.attentionListener){getApp().eventBus.off('order-attention-change',this.attentionListener);this.attentionListener=null;}},
  onUnload(){this.onHide();},
  openSellerOrders(){wx.navigateTo({url:'/pages/orders/index?role=seller&status=WAITING_DELIVERY'});},
  openReceiptOrders(){wx.navigateTo({url:'/pages/orders/index?role=buyer&status=DELIVERED'});},
  openPage(e) {
    const url = e.currentTarget.dataset.url;
    if (url === '/pages/release/index' && !requireTradingProfile(url)) return;
    wx.navigateTo({ url });
  },
  editProfile() {
    const mode=hasMarketProfile(market.getProfile())?'mode=edit&':'';
    wx.navigateTo({ url: `/pages/profile/setup?${mode}returnTo=${encodeURIComponent('/pages/my/index')}` });
  },
  openListings() { wx.navigateTo({ url: '/pages/my/listings/index' }); },
})));
