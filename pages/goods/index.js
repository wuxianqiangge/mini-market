const choosePayment=require('../../utils/paymentChoice');
const paymentResult=require('../../utils/paymentResult');
const market = require('../../utils/market');
const { requireTradingProfile, isOwnListing } = require('../../utils/marketAccess');
Page(require('../../utils/homeSharing')('pages/goods/index',require('../../utils/serverPage')({

  openMerchant(){if(this.data.good?.sellerId)wx.navigateTo({url:'/pages/merchant/index?id='+encodeURIComponent(this.data.good.sellerId)});},
  ...require('../../utils/buyerSubscriptions').paymentSubscriptionHandlers,
  onImageError(event){require('../../utils/imageFallback').call(this,event);},
  data: { good: null, balance: 0, orders: [], isOwn: false, isServer:Boolean(market.isServer), consumption:0,withdrawable:0,cooling:0 },
  onLoad(options) { this.id = options.id;this.commissionId=options.commissionId||''; this.loadData(); },
  onShow() { this.paymentSubscriptionHidden=false;if (this.id) this.loadData(); },
  onHide() { this.cancelPaymentSubscription(); },
  onUnload() { this.cancelPaymentSubscription(); },
  loadData() { const good = market.getCurrentGoods(this.id); const wallet=market.getWallet(); this.setData({ good:good?{...good,shippingText:good.statsReady===false?'统计中':require('../../utils/reviewText').shippingText(good.averageShipMs)}:null,wechatPayment:Boolean(market.getPaymentCapabilities?.().wechat), balance:market.getTradingBalance ? market.getTradingBalance(good?.category) : market.getBalance(), consumption:wallet.spendablePoints/100,withdrawable:wallet.withdrawablePoints/100,cooling:(wallet.coolingPoints || 0)/100, orders: market.getOrders(), isOwn: isOwnListing(good, market.getProfile()) }); },
  contactSeller() { const good = this.data.good; if (!good) return; wx.navigateTo({ url: `/pages/chat/index?userId=${encodeURIComponent(good.sellerId)}&name=${encodeURIComponent(good.seller)}` }); },
  previewImage() { const image=this.data.good && this.data.good.image;if(image)wx.previewImage({current:image,urls:[image]}); },
  async buyNow() {
    if (this.buying) return;
    const good = this.data.good;
    if (!good) return;
    if (!requireTradingProfile(`/pages/goods/index?id=${good.id}`)) return;
    if (isOwnListing(good, market.getProfile())) {
      wx.showToast({ title: '不能购买自己发布的商品', icon: 'none' });
      return;
    }
    const buyerId=market.getProfile()?.userId;
    const keyStorage = market.isServer ? `mini_server_purchase_${market.getProfile().userId}_${good.id}${this.commissionId?'_commission_'+this.commissionId:''}` : '';
    this.purchaseKey = this.purchaseKey || (keyStorage && wx.getStorageSync(keyStorage)) || `MM${Date.now()}${Math.floor(Math.random() * 1000000)}`;
    if (keyStorage) wx.setStorageSync(keyStorage, this.purchaseKey);
    this.buying = true;
    let result;
    try { result = this.commissionId?await require('../../utils/commissions').checkout(this.commissionId,good.id,good.priceMinor,this.purchaseKey):await market.checkoutGood(good.id, this.purchaseKey, good.priceMinor); }
    catch(error) { market.errorToast(error); return; }
    finally { this.buying = false; }
    if (!result.ok) {
      const messages = {
        'sold-out': '这件商品已经售罄',
        insufficient: '已有积分不足，微信订单支付尚未开通',
        'already-ordered': '这件商品已有待完成订单',
        'not-found': '这件商品暂时找不到',
        'reservation-limit':'最多保留3个待支付订单',
        'price-changed':'价格已变化，请重新查看商品',
      };
      wx.showToast({ title: messages[result.reason] || '暂时无法下单，请刷新后重试', icon: 'none' });
      this.loadData();
      return;
    }
    if (keyStorage) wx.removeStorageSync(keyStorage);
    this.purchaseKey = null;
    if (result.order.status==='PENDING_PAYMENT') {
      try {const choice=await choosePayment({...result.order,category:good.category,priceMinor:good.priceMinor});if(choice){const payment=await market.payOrder(result.order.id,choice);wx.showToast({title:paymentResult(payment),icon:payment.ok?'success':'none'});const subscription=await require('../../utils/buyerSubscriptions').offerBuyerPaymentSubscription(market,wx,result.order.id,payment,buyerId,this);if(subscription.abandoned || this.paymentSubscriptionHidden)return;}}catch(error){market.errorToast(error);}
      wx.navigateTo({url:'/pages/orders/index'});
      return;
    }
    wx.showModal({
      title: market.isServer ? '下单成功' : '演示下单成功',
      content: `已扣除 ${good.price} 积分并创建订单，请在订单页跟踪发货。`,
      showCancel: false,
      success: () => {
        this.loadData();
        wx.navigateTo({ url: '/pages/orders/index' });
      },
    });
  },
})));
