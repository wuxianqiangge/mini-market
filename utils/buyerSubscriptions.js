function subscribeBuyerOrder(market, wx, orderId, status, isCurrent = () => true) {
  const buyerId = market.getProfile?.()?.userId;
  const config = market.getBuyerSubscriptionConfig?.();
  const kinds = (status === 'WAITING_DELIVERY' ? ['delivery', 'refund'] : ['refund']).filter(kind => config?.templates?.[kind]);
  if (!config?.enabled || !kinds.length || typeof wx.requestSubscribeMessage !== 'function') return Promise.resolve({ unavailable: true, accepted: 0 });
  // Keep this synchronous until the native prompt; it runs directly from a bindtap handler.
  return new Promise((resolve, reject) => wx.requestSubscribeMessage({
    tmplIds: kinds.map(kind => config.templates[kind]),
    success: async result => {
      if (!isCurrent() || buyerId !== market.getProfile?.()?.userId) return resolve({ accepted: 0, stale: true });
      const accepted = kinds.filter(kind => result[config.templates[kind]] === 'accept');
      if (!accepted.length) return resolve({ accepted: 0 });
      try {
        await market.saveBuyerSubscription({ orderId, accepted, templates: config.templates }, buyerId);
        resolve(isCurrent() && buyerId === market.getProfile?.()?.userId ? { accepted: accepted.length } : { accepted: 0, stale: true });
      } catch (error) { reject(error); }
    },
    fail: () => reject(new Error('未能开启微信提醒，可稍后重试，不影响交易')),
  }));
}

const offeredPayments = new WeakMap();
const pendingOffers = new WeakMap();
function offerBuyerPaymentSubscription(market, wx, orderId, payment, buyerId, page) {
  const config = market.getBuyerSubscriptionConfig?.();
  if (payment?.ok !== true || page.paymentSubscriptionHidden || !buyerId || buyerId !== market.getProfile?.()?.userId || !config?.enabled ||
      !['delivery', 'refund'].some(kind => config.templates?.[kind]) || typeof wx.requestSubscribeMessage !== 'function') return Promise.resolve({ skipped: true });
  let offered = offeredPayments.get(market);
  if (!offered) { offered = new Set(); offeredPayments.set(market, offered); }
  const key = JSON.stringify([buyerId, orderId]);
  if (offered.has(key) || pendingOffers.has(page)) return Promise.resolve({ skipped: true });
  offered.add(key);
  // Payment includes asynchronous server verification. Render a fresh bindtap button for authorization.
  return new Promise(resolve => {
    pendingOffers.set(page, { market, wx, orderId, buyerId, resolve, busy: false });
    page.setData({ paymentSubscriptionPrompt: true, paymentSubscriptionBusy: false });
  });
}
function finishOffer(page, result) {
  const pending = pendingOffers.get(page);
  if (!pending) return;
  pendingOffers.delete(page);
  page.setData({ paymentSubscriptionPrompt: false, paymentSubscriptionBusy: false });
  pending.resolve(result);
}
const paymentSubscriptionHandlers = {
  acceptPaymentSubscription() {
    const pending = pendingOffers.get(this);
    if (!pending || pending.busy) return;
    const { market, wx, buyerId, orderId } = pending;
    if (buyerId !== market.getProfile?.()?.userId) return finishOffer(this, { accepted: 0, stale: true });
    pending.busy = true;
    // No await or network request may precede this call from the page's tap event.
    const subscription = subscribeBuyerOrder(market, wx, orderId, 'WAITING_DELIVERY', () => pendingOffers.get(this) === pending);
    this.setData({ paymentSubscriptionBusy: true });
    return subscription.then(result => {
      if (pendingOffers.get(this) !== pending) return;
      if (!result.stale && buyerId === market.getProfile?.()?.userId) wx.showToast({ title: result.accepted ? '订阅已提交，以微信发送结果为准' : '未订阅，不影响交易', icon: 'none' });
      finishOffer(this, result);
    }, () => {
      if (pendingOffers.get(this) !== pending) return;
      if (pendingOffers.get(this) === pending && buyerId === market.getProfile?.()?.userId) wx.showToast({ title: '提醒暂未开启，可在订单页重试', icon: 'none' });
      finishOffer(this, { accepted: 0 });
    });
  },
  skipPaymentSubscription() {
    if (!pendingOffers.get(this)?.busy) finishOffer(this, { accepted: 0 });
  },
  cancelPaymentSubscription() {
    this.paymentSubscriptionHidden = true;
    finishOffer(this, { abandoned: true, accepted: 0 });
  },
};
module.exports = { subscribeBuyerOrder, offerBuyerPaymentSubscription, paymentSubscriptionHandlers };
