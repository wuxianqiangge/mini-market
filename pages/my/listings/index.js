const market = require('../../../utils/market');
const { requireMarketProfile } = require('../../../utils/marketAccess');

Page(require('../../../utils/homeSharing')('pages/my/listings/index',require('../../../utils/serverPage')({
  ...require('../../../utils/merchantSubscriptions').merchantPromptHandlers,
  onImageError(event){require('../../../utils/imageFallback').call(this,event);},
  data: { goods: [], rawGoods: [], selectedStatus: 'on-sale', sellingCount: 0, unlistedCount: 0 },
  async onShow() {
    if (!requireMarketProfile('/pages/my/listings/index')) return;
    this.setData({merchantNoticeEnabled:!!market.getMerchantSubscriptionConfig?.()?.enabled});
    await this.loadListings(true);
  },
  onHide(){this.cancelMerchantPrompt();this.listSequence=(this.listSequence||0)+1;},
  onUnload(){this.onHide();},
  async enableOrderNotice(event){
    const id=event.currentTarget.dataset.id,good=this.data.goods.find(g=>g.id===id),user=market.getProfile()?.userId;
    if(!good||good.listingStatus!=='on-sale'||!good.noticeMissing)return;
    const result=await require('../../../utils/merchantSubscriptions').offerMerchantSubscription(this,market,wx,'order',id,good.noticeMissing,{replenish:true});
    if(!result.abandoned&&user===market.getProfile()?.userId)await this.loadListings(true);
  },
  async loadListings(reset = true) {
    const profile = market.getProfile();
    if (!profile) return;
    const status = this.data.selectedStatus;
    const sequence = (this.listSequence || 0) + 1; this.listSequence = sequence;
    const rawGoods = market.isServer ? await market.loadMyListings(status, reset) : market.getMyListings(profile.userId);
    if (sequence !== this.listSequence || status !== this.data.selectedStatus) return;
    const counts = market.isServer ? market.getCounts() : { selling: rawGoods.filter((item) => item.listingStatus === 'on-sale').length, unlisted: rawGoods.filter((item) => item.listingStatus === 'off-shelf').length };
    this.setData({ rawGoods, goods: rawGoods.filter((item) => item.listingStatus === status), sellingCount: counts.selling, unlistedCount: counts.unlisted });
  },
  async onReachBottom() {
    if (!market.isServer || this.loadingMore) return;
    this.loadingMore = true;
    try { await this.loadListings(false); } finally { this.loadingMore = false; }
  },
  async chooseStatus(event) {
    const selectedStatus = event.currentTarget.dataset.status;
    if (!['on-sale', 'off-shelf'].includes(selectedStatus)) return;
    this.setData({ selectedStatus, goods: [] });
    await this.loadListings(true);
  },
  openGood(event) {
    const id = event.currentTarget.dataset.id;
    if (!market.getCurrentGoods(id)) {
      wx.showToast({ title: '商品已下架，买家暂不可见', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/goods/index?id=${encodeURIComponent(id)}` });
  },
  editGood(event) {
    wx.navigateTo({ url: `/pages/release/index?id=${encodeURIComponent(event.currentTarget.dataset.id)}` });
  },
  toggleListing(event) {
    const id = event.currentTarget.dataset.id;
    const profile = market.getProfile();
    const listing = market.getMyListings(profile && profile.userId).find((item) => item.id === id);
    if (!listing) {
      wx.showToast({ title: '找不到这件藏品', icon: 'none' });
      this.onShow();
      return;
    }
    const nextStatus = listing.listingStatus === 'on-sale' ? 'off-shelf' : 'on-sale';
    const applyStatus = async () => {
      let updated;
      try { updated = await market.setListingStatus(id, nextStatus, profile.userId); }
      catch (error) { market.errorToast(error); return; }
      if (!updated) wx.showToast({ title: nextStatus === 'on-sale' ? '库存为零，补充库存后再上架' : '下架失败，请刷新重试', icon: 'none' });
      else wx.showToast({ title: nextStatus === 'on-sale' ? '已重新上架' : '商品已下架', icon: 'success' });
      await this.onShow();
    };
    if (nextStatus === 'off-shelf') {
      wx.showModal({ title: '确认下架？', content: '下架后买家将无法在集市和搜索中看到此商品；已有订单仍可继续处理。', confirmText: '确认下架', success: (result) => { if (result.confirm) applyStatus(); } });
      return;
    }
    applyStatus();
  },
  async deleteListing(event){
    const id=event?.currentTarget?.dataset?.id;
    if(!market.isServer || this.deleting)return;
    const yes=await new Promise(resolve=>wx.showModal({title:id?'删除下架商品？':'清空已下架商品？',content:'从我的发布记录移除，已有订单和交易记录保留。',success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
    if(!yes)return;this.deleting=true;
    try{let result;do{result=await market.hideListings(id?{id}:{all:true,...(result?{before:result.before}:{})});}while(result.more);await this.loadListings(true);}catch(e){market.errorToast(e);}finally{this.deleting=false;}
  },
  publish() { wx.navigateTo({ url: '/pages/release/index' }); },
})));
