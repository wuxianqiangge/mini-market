const moveOrder=require('./demoOrderStateMachine');
const { isNicknameValid } = require('./identity');
const { parsePoints, formatPoints, calculateWithdrawalFee } = require('./points');

const seedGoods = [
  { id: 'm001', name: '火焰精灵 · 限定闪卡', category: '怪物', price: 1280, seller: '示例卖家1', sellerId: 'demo-seller-1', sellerAvatar: '/static/chat/avatar-demo.png', stock: 1, image: '/static/home/card0.png', desc: '官方活动限定收藏卡，保存状态很好，附原装卡套。', tags: ['限定', '收藏级'], color: '#f2d49f', createdAt: Date.now() - 3600000 * 8 },
  { id: 'm002', name: '森林精灵 · 手办模型', category: '怪物', price: 860, seller: '示例卖家2', sellerId: 'demo-seller-2', sellerAvatar: '/static/chat/avatar-demo.png', stock: 1, image: '/static/home/card1.png', desc: '手工涂装树精模型，细节完整，适合桌面摆件。', tags: ['手办', '手工涂装'], color: '#c7dbc9', createdAt: Date.now() - 3600000 * 20 },
  { id: 'm003', name: '果冻精灵 · 稀有宠物蛋', category: '怪物', price: 420, seller: '示例卖家3', sellerId: 'demo-seller-3', sellerAvatar: '/static/chat/avatar-demo.png', stock: 3, image: '/static/home/card2.png', desc: '深渊区收集到的稀有史莱姆宠物蛋，附养护说明。', tags: ['稀有', '可繁育'], color: '#cdd9eb', createdAt: Date.now() - 3600000 * 30 },
  { id: 'm004', name: '月亮徽章 · 典藏徽章套组', category: '怪物', price: 260, seller: '示例卖家4', sellerId: 'demo-seller-4', sellerAvatar: '/static/chat/avatar-demo.png', stock: 2, image: '/static/home/card3.png', desc: '四枚一套，官方典藏系列，全部带原盒。', tags: ['徽章', '成套出'], color: '#d4d6ef', createdAt: Date.now() - 3600000 * 42 },
  { id: 'm005', name: '幻想绘本 · 设定集', category: '其他', price: 99, seller: '示例卖家5', sellerId: 'demo-seller-5', sellerAvatar: '/static/chat/avatar-demo.png', stock: 5, image: '/static/home/card3.png', desc: '怪物世界观官方设定图鉴，附赠特别明信片。', tags: ['图鉴', '现货'], color: '#d3c3b0', createdAt: Date.now() - 3600000 * 56 },
];

const goodsKey = 'mini_market_goods';
const ordersKey = 'mini_market_orders';
const chatsKey = 'mini_market_chats';
const balanceKey = 'mini_market_points';
const sellerEarningsKey = 'mini_market_seller_earnings';
const walletKey = 'mini_market_wallet';
const walletsKey = 'mini_market_wallets';
const profileKey = 'mini_market_profile';
const withdrawalsKey = 'mini_market_withdrawals';

function read(key, fallback) {
  try {
    const value = wx.getStorageSync(key);
    return value === '' || value === undefined || value === null ? fallback : value;
  } catch (error) {
    return fallback;
  }
}

function write(key, value) {
  try {
    wx.setStorageSync(key, value);
  } catch (error) {
    return false;
  }
  return true;
}

function asMinorUnits(value) {
  if (typeof value === 'number' && value === 0) return 0;
  const parsed = parsePoints(value);
  return parsed === null ? 0 : parsed;
}

function normalizedWallet(wallet) {
  const normalized = {
    spendablePoints: Number.isSafeInteger(wallet.spendablePoints) && wallet.spendablePoints >= 0 ? wallet.spendablePoints : 0,
    frozenPoints: Number.isSafeInteger(wallet.frozenPoints) && wallet.frozenPoints >= 0 ? wallet.frozenPoints : 0,
    withdrawablePoints: Number.isSafeInteger(wallet.withdrawablePoints) && wallet.withdrawablePoints >= 0 ? wallet.withdrawablePoints : 0,
  };
  return { ...normalized, totalPoints: normalized.spendablePoints + normalized.frozenPoints + normalized.withdrawablePoints };
}

function formatPublishTime(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function currentWalletUserId() {
  const profile = getProfile();
  return profile && profile.userId ? profile.userId : 'local-demo-user';
}

function saveWallet(wallet, userId = currentWalletUserId()) {
  const normalized = normalizedWallet(wallet);
  const wallets = read(walletsKey, {});
  wallets[userId] = normalized;
  write(walletsKey, wallets);
  if (userId === currentWalletUserId()) write(walletKey, normalized);
  return normalized;
}

function getRawWallet(userId = currentWalletUserId()) {
  const wallets = read(walletsKey, {});
  if (wallets && wallets[userId] && typeof wallets[userId] === 'object') return saveWallet(wallets[userId], userId);
  if (userId !== currentWalletUserId()) return saveWallet({ spendablePoints: 0, frozenPoints: 0, withdrawablePoints: 0 }, userId);

  const saved = read(walletKey, null);
  if (saved && typeof saved === 'object') return saveWallet(saved, userId);

  // Migrate the earlier demo's whole-point keys to hundredths exactly once.
  const legacySpendable = read(balanceKey, 2600);
  const legacyWithdrawable = read(sellerEarningsKey, 0);
  return saveWallet({
    spendablePoints: asMinorUnits(typeof legacySpendable === 'number' ? legacySpendable : 2600),
    frozenPoints: 0,
    withdrawablePoints: asMinorUnits(typeof legacyWithdrawable === 'number' ? legacyWithdrawable : 0),
  }, userId);
}

function getProfile() {
  const profile = read(profileKey, null);
  return profile && typeof profile === 'object' ? profile : null;
}

function saveProfile(profile) {
  if (!profile || !isNicknameValid(profile.nickname)) return false;
  const current = getProfile();
  const renameCount = current ? current.renameCount : 0;
  const sameNickname = current && current.nickname === profile.nickname;
  if (current && !sameNickname && renameCount >= 1) return false;
  const next = {
    userId: (current && current.userId) || profile.userId || 'local-demo-user',
    nickname: profile.nickname,
    avatarUrl: profile.avatarUrl || (current && current.avatarUrl) || '/static/avatar1.png',
    renameCount: sameNickname ? renameCount : (current ? renameCount + 1 : 0),
    updatedAt: Date.now(),
  };
  return write(profileKey, next);
}

function normalizeGood(item) {
  const safeItem = { ...item };
  delete safeItem.condition;
  delete safeItem.shipping;
  const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
  const parsedPrice = Number.isSafeInteger(item.priceMinor) && item.priceMinor >= 0
    ? item.priceMinor
    : asMinorUnits(item.price);
  const price = Number(formatPoints(parsedPrice));
  const stock = Math.max(0,Number.isFinite(item.stock)?item.stock:1);
  let listingStatus=item.listingStatus==='off-shelf'?'off-shelf':'on-sale';
  let offShelfReason=item.offShelfReason || (listingStatus==='off-shelf'?'manual':'');
  if(stock===0 && listingStatus==='on-sale'){listingStatus='off-shelf';offShelfReason='out-of-stock';}
  if(stock>0 && listingStatus==='off-shelf' && offShelfReason==='out-of-stock'){listingStatus='on-sale';offShelfReason='';}
  const images = Array.isArray(item.images) && item.images.length
    ? item.images.filter((image) => typeof image === 'string')
    : (item.image ? [item.image] : []);
  return {
    ...safeItem,
    category: item.category === '其他' ? '其他' : '怪物',
    priceMinor: parsedPrice,
    price,
    sellerId: item.sellerId || (String(item.id || '').startsWith('u') ? currentWalletUserId() : `demo-${item.id || 'seller'}`),
    seller: item.seller || '集市藏家',
    sellerAvatar: item.sellerAvatar || '/static/avatar1.png',
    listingStatus,offShelfReason,
    images,
    image: item.image || images[0] || '',
    stock,
    tags: Array.isArray(item.tags) ? item.tags : [],
    createdAt,
    createdAtText: formatPublishTime(createdAt),
  };
}

function getStoredGoods() {
  const saved = read(goodsKey, null);
  const goods = Array.isArray(saved) ? saved : seedGoods;
  const normalized = goods.map(normalizeGood);
  const needsMigration = !Array.isArray(saved) || goods.some((item,index) => (
    item.listingStatus!==normalized[index].listingStatus || item.offShelfReason!==normalized[index].offShelfReason
    ||
    item.condition !== undefined
    || item.shipping !== undefined
    || !Number.isSafeInteger(item.priceMinor)
    || !Array.isArray(item.images)
    || !['on-sale', 'off-shelf'].includes(item.listingStatus)
    || !['怪物', '其他'].includes(item.category)
  ));
  if (needsMigration) {
    write(goodsKey, normalized);
  }
  return normalized;
}

function getGoods() {
  processDemoDeadlines();
  return getStoredGoods().filter((item) => item.listingStatus === 'on-sale' && item.stock>0);
}

function normalizeOrder(order) {
  const safeOrder = { ...order };
  delete safeOrder.condition;
  delete safeOrder.shipping;
  const priceMinor = Number.isSafeInteger(order.priceMinor) && order.priceMinor >= 0
    ? order.priceMinor
    : asMinorUnits(order.price);
  return {
    ...safeOrder,
    status:order.disputeStatus==='open' && ['WAITING_DELIVERY','DELIVERED','pending','shipped'].includes(order.status) ? 'DISPUTED' : ({'awaiting-payment':'PENDING_PAYMENT',pending:'WAITING_DELIVERY',shipped:'DELIVERED',completed:'COMPLETED',cancelled:'CANCELLED',refunded:'REFUNDED'})[order.status] || order.status,
    disputeFromStatus:order.disputeFromStatus || ({pending:'WAITING_DELIVERY',shipped:'DELIVERED'})[order.status] || order.status,
    buyerId: order.buyerId || (order.role === 'buyer' ? currentWalletUserId() : ''),
    buyerName: order.buyerName || (order.role === 'buyer' && getProfile() ? getProfile().nickname : ''),
    priceMinor,
    price: Number(formatPoints(priceMinor)),
    createdAt: Number.isFinite(order.createdAt) ? order.createdAt : Date.now(),
  };
}

function getOrders() {
  processDemoDeadlines();
  const orders = read(ordersKey, []);
  if (!Array.isArray(orders)) return [];
  const normalized = orders.map(normalizeOrder);
  if (orders.some((order) => order.condition !== undefined || order.shipping !== undefined || !order.buyerId || !Number.isSafeInteger(order.priceMinor) || !Number.isFinite(order.createdAt))) {
    write(ordersKey, normalized);
  }
  return normalized;
}

function getUserOrders(userId = currentWalletUserId(), role = 'buyer') {
  if (!userId || !['buyer', 'seller'].includes(role)) return [];
  return getOrders()
    .filter((order) => !Array.isArray(order.hiddenFor) || !order.hiddenFor.includes(userId))
    .filter((order) => (role === 'seller'
      ? order.sellerId === userId
      : (order.buyerId === userId || (!order.buyerId && order.role === 'buyer' && order.sellerId !== userId))))
    .map((order) => {
      const counterpartyName = role === 'seller' ? (order.buyerName || '买家') : (order.seller || '卖家');
      const counterpartyRole = role === 'seller' ? '买家' : '卖家';
      return {
        ...order,
        viewerRole: role,
        counterpartyName,
        counterpartyLabel: `${counterpartyRole} · ${counterpartyName}`,
      };
    });
}

function saveOrders(orders) {
  write(ordersKey, orders.map(normalizeOrder));
}

function deleteOrder(id, userId = currentWalletUserId()) {
  const orders = getOrders();
  const order = orders.find((item) => item.id === id);
  if (!userId || !order || !['COMPLETED','CANCELLED','REFUNDED'].includes(order.status) || (order.buyerId !== userId && order.sellerId !== userId)) return false;
  const hiddenFor = Array.isArray(order.hiddenFor) ? order.hiddenFor : [];
  if (hiddenFor.includes(userId)) return true;
  order.hiddenFor = [...hiddenFor, userId];
  return write(ordersKey, orders);
}

function getChats() {
  return read(chatsKey, [{ userId: 'demo-seller-1', name: '示例卖家1', avatar: '/static/chat/avatar-demo.png', messages: [{ from: 1, content: '这是本地示例消息，用来预览商品咨询。', time: Date.now() - 3600000 }] }]);
}

function saveChats(chats) {
  write(chatsKey, chats);
}

function getBalance() {
  return Number((getRawWallet().spendablePoints / 100).toFixed(2));
}

function saveBalance(value) {
  const points = asMinorUnits(value);
  const wallet = getRawWallet();
  saveWallet({ ...wallet, spendablePoints: points });
}

function getSellerEarnings() {
  return Number((getRawWallet().withdrawablePoints / 100).toFixed(2));
}

function getCurrentGoods(id) {
  return getGoods().find((item) => item.id === id);
}

function getListingById(id) {
  return getStoredGoods().find((item) => item.id === id);
}

function getMyListings(userId = currentWalletUserId()) {
  return getStoredGoods()
    .filter((item) => item.sellerId === userId)
    .map((item) => ({
      ...item,
      stockLabel: item.stock > 0 ? `剩余 ${item.stock} 件` : '已售罄',
      statusLabel: item.listingStatus === 'on-sale' ? '在售' : '已下架',
      actionLabel: item.listingStatus === 'on-sale' ? '下架' : (item.stock > 0 ? '重新上架' : '库存不足'),
    }));
}

function setListingStatus(id, status, userId = currentWalletUserId()) {
  if (!id || !['on-sale', 'off-shelf'].includes(status)) return false;
  const profile = getProfile();
  if (!profile || profile.userId !== userId) return false;
  const goods = getStoredGoods();
  const good = goods.find((item) => item.id === id && item.sellerId === profile.userId);
  if (!good || (status === 'on-sale' && good.stock < 1)) return false;
  good.listingStatus = status;good.offShelfReason=status==='off-shelf'?'manual':'';
  good.updatedAt = Date.now();
  return write(goodsKey, goods);
}

function updateListing(id, values) {
  const profile = getProfile();
  if (!profile || !id || !values || typeof values !== 'object') return null;
  const goods = getStoredGoods();
  const index = goods.findIndex((item) => item.id === id && item.sellerId === profile.userId);
  if (index < 0) return null;
  const current = goods[index];
  if (getOrders().some(order=>order.goodId===id && ['PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'].includes(order.status))) return null;
  const nextImages = Array.isArray(values.images)
    ? values.images.filter((image) => typeof image === 'string')
    : (values.image ? [values.image] : current.images);
  if(nextImages.length!==1)throw new Error('每个商品只能上传一张图片');
  const image = values.image || nextImages[0] || current.image;
  const next = normalizeGood({
    ...current,
    name: typeof values.name === 'string' ? values.name.trim() : current.name,
    category: ['怪物', '其他'].includes(values.category) ? values.category : current.category,
    priceMinor: Number.isSafeInteger(values.priceMinor) && values.priceMinor > 0 ? values.priceMinor : current.priceMinor,
    stock: Number.isInteger(values.stock) && values.stock >= 0 && values.stock <= 99 ? values.stock : current.stock,
    desc: typeof values.desc === 'string' ? values.desc : current.desc,
    image,
    images: nextImages.length ? nextImages : [image],
    tags: Array.isArray(values.tags) ? values.tags : current.tags,
    updatedAt: Date.now(),
  });
  goods[index] = next;
  if (!write(goodsKey, goods)) return null;
  return next;
}

function addOrder(order) {
  const orders = getOrders();
  const normalized = normalizeOrder(order);
  orders.unshift(normalized);
  saveOrders(orders);
  return normalized;
}

function updateOrder(id, values) {
  const orders = getOrders().map((order) => (order.id === id ? normalizeOrder({ ...order, ...values }) : order));
  saveOrders(orders);
  return orders.find((order) => order.id === id);
}

function shipOrder(id, sellerId, proof) {
  if (!sellerId) return false;
  const orders = getOrders();
  const order = orders.find((item) => item.id === id);
  if (!order || order.sellerId !== sellerId || order.status !== 'WAITING_DELIVERY' || order.disputeStatus==='open') return false;
  order.deliveryEvidence={description:'卖家确认已交付',images:[],created_at:new Date().toISOString()};
  moveOrder(order,'DELIVERED',sellerId,'delivered','卖家确认已交付');
  order.tracking = '';
  order.shippedAt = Date.now();
  order.receiptDueAt=order.shippedAt+7*86400000;
  return write(ordersKey, orders.map(normalizeOrder)) ? order : false;
}

function reserveGood(id) {
  const goods = getStoredGoods();
  const good = goods.find((item) => item.id === id && item.listingStatus === 'on-sale');
  if (!good || good.stock < 1) return false;
  good.stock -= 1;
  write(goodsKey, goods);
  return true;
}

function confirmReceipt(id, buyerId = currentWalletUserId()) {
  const orders = getOrders();
  const order = orders.find((item) => item.id === id);
  if (!order || order.buyerId !== buyerId || order.status !== 'DELIVERED' || order.disputeStatus==='open') return false;
  const sellerWallet = order.sellerId ? getRawWallet(order.sellerId) : null;
  if (sellerWallet && sellerWallet.frozenPoints < order.priceMinor) return false;
  moveOrder(order,'COMPLETED',buyerId,'receipt');
  order.completedAt = Date.now();
  if (sellerWallet) {
    const originalWallets = read(walletsKey, {});
    const settledWallet = normalizedWallet({
      ...sellerWallet,
      frozenPoints: sellerWallet.frozenPoints - order.priceMinor,
      withdrawablePoints: sellerWallet.withdrawablePoints + order.priceMinor,
    });
    originalWallets[order.sellerId] = settledWallet;
    if (!write(walletsKey, originalWallets)) return false;
    if (order.sellerId === currentWalletUserId()) write(walletKey, settledWallet);
  }
  if (!write(ordersKey, orders.map(normalizeOrder))) {
    if (sellerWallet) {
      const wallets = read(walletsKey, {});
      wallets[order.sellerId] = sellerWallet;
      write(walletsKey, wallets);
      if (order.sellerId === currentWalletUserId()) write(walletKey, sellerWallet);
    }
    return false;
  }
  const lots=read('mini_market_demo_income',[]);lots.push({orderId:id,userId:order.sellerId,remaining:order.priceMinor,unlockAt:Date.now()+3*86400000});write('mini_market_demo_income',lots);
  return true;
}

const demoOrderRules = { payment_minutes:15,shipping_hours:12,refund_hours:12,receipt_days:7,lock_scope:'inventory' };
let processingDemoDeadlines=false;
function processDemoDeadlines() {
  if (processingDemoDeadlines) return;
  processingDemoDeadlines=true;
  try {
    const orders=read(ordersKey,[]).map(normalizeOrder);
    if (!Array.isArray(orders)) return;
    for (const order of orders) {
      if (order.status==='PENDING_PAYMENT' && order.paymentExpiresAt<=Date.now()) cancelOrder(order.id,order.buyerId);
      if (order.status==='DELIVERED' && order.deliveryEvidence && order.disputeStatus!=='open' && order.receiptDueAt && order.receiptDueAt<=Date.now()) confirmReceipt(order.id,order.buyerId);
    }
  } finally { processingDemoDeadlines=false; }
}
function checkoutGood(goodId,orderId,expectedPriceMinor) {
  if (!orderId) return {ok:false,reason:'invalid'};
  const orders=getOrders(),duplicate=orders.find(order=>order.id===orderId);
  if (duplicate) return duplicate.goodId===goodId ? {ok:true,order:duplicate} : {ok:false,reason:'idempotency-conflict'};
  const profile=getProfile(),goods=getStoredGoods(),good=goods.find(item=>item.id===goodId && item.listingStatus==='on-sale');
  if (!profile || !isNicknameValid(profile.nickname)) return {ok:false,reason:'profile-required'};
  if (!good) return {ok:false,reason:'not-found'};
  if (good.sellerId===profile.userId) return {ok:false,reason:'own-listing'};
  if (good.stock<1) return {ok:false,reason:'sold-out'};
  if (expectedPriceMinor!==undefined && expectedPriceMinor!==good.priceMinor) return {ok:false,reason:'price-changed'};
  const reserveWallet=getRawWallet();
  if (Math.max(reserveWallet.spendablePoints,reserveWallet.withdrawablePoints)<good.priceMinor) return {ok:false,reason:'insufficient'};
  if (orders.filter(order=>order.buyerId===profile.userId && order.status==='PENDING_PAYMENT').length>=3) return {ok:false,reason:'reservation-limit'};
  if (orders.some(order=>order.goodId===goodId && order.buyerId===profile.userId && ['PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'].includes(order.status))) return {ok:false,reason:'already-ordered'};
  const originalGoods=goods.map(item=>({...item})),now=Date.now();
  const order=normalizeOrder({id:orderId,goodId,sellerId:good.sellerId,buyerId:profile.userId,buyerName:profile.nickname,title:good.name,image:good.image,seller:good.seller,
    category:good.category,priceMinor:good.priceMinor,status:'PENDING_PAYMENT',createdAt:now,paymentExpiresAt:now+15*60000,policy:{...demoOrderRules},disputeStatus:'none',consumptionPaidMinor:0,withdrawablePaidMinor:0});
  good.stock--;if(good.stock===0){good.listingStatus='off-shelf';good.offShelfReason='out-of-stock';}
  if (!write(goodsKey,goods)) return {ok:false,reason:'storage'};
  if (!write(ordersKey,[order,...orders])) {write(goodsKey,originalGoods);return {ok:false,reason:'storage'};}
  return {ok:true,order};
}
function payOrder(id,choice) {
  if (!['CONSUMPTION','WITHDRAWABLE'].includes(choice)) throw new Error('请选择积分类型');
  const orders=getOrders(),order=orders.find(item=>item.id===id),profile=getProfile();
  if (!order || !profile || order.buyerId!==profile.userId) throw new Error('无权支付此订单');
  if (['WAITING_DELIVERY','DELIVERED','COMPLETED'].includes(order.status)) {if(order.paymentChoice!==choice) throw new Error('订单已使用其他积分支付');return {ok:true};}
  if (order.status!=='PENDING_PAYMENT' || order.paymentExpiresAt<=Date.now()) return {ok:false,reason:'expired'};
  const wallet=getRawWallet(),sellerWallet=getRawWallet(order.sellerId),oldWallets=read(walletsKey,{});
  const consumption=choice==='CONSUMPTION' ? order.priceMinor : 0,available=choice==='WITHDRAWABLE' ? order.priceMinor : 0;
  if (consumption>wallet.spendablePoints || available>wallet.withdrawablePoints-read('mini_market_demo_income',[]).filter(lot=>lot.userId===profile.userId && lot.unlockAt>Date.now()).reduce((n,lot)=>n+lot.remaining,0)) throw new Error('所选积分余额不足');
  const next={...oldWallets};
  next[profile.userId]=normalizedWallet({...wallet,spendablePoints:wallet.spendablePoints-consumption,withdrawablePoints:wallet.withdrawablePoints-available});
  next[order.sellerId]=normalizedWallet({...sellerWallet,frozenPoints:sellerWallet.frozenPoints+order.priceMinor});
  if (!write(walletsKey,next)) throw new Error('演示积分保存失败');
  if (!write(walletKey,next[profile.userId])) {write(walletsKey,oldWallets);throw new Error('演示积分保存失败');}
  moveOrder(order,'WAITING_DELIVERY',profile.userId,'paid',choice);order.paymentChoice=choice;order.paidAt=Date.now();order.shipDueAt=order.paidAt+12*3600000;order.refundEligibleAt=order.shipDueAt;
  order.consumptionPaidMinor=consumption;order.withdrawablePaidMinor=available;
  if (!write(ordersKey,orders)) {write(walletsKey,oldWallets);write(walletKey,wallet);throw new Error('演示订单保存失败');}
  if(available){const lots=read('mini_market_demo_income',[]);let left=available;for(const lot of lots){if(lot.userId===profile.userId && lot.unlockAt>Date.now()){const take=Math.min(left,lot.remaining);lot.remaining-=take;left-=take;}}write('mini_market_demo_income',lots);}
  return {ok:true};
}
function cancelOrder(id,buyerId=currentWalletUserId()) {
  const orders=getOrders(),order=orders.find(item=>item.id===id);
  if (!order || order.buyerId!==buyerId) throw new Error('无权取消订单');
  if (order.status==='CANCELLED') return true;
  if (order.status!=='PENDING_PAYMENT') throw new Error('只能取消待支付订单');
  const goods=getStoredGoods(),originalGoods=goods.map(item=>({...item})),good=goods.find(item=>item.id===order.goodId);
  if (!good) throw new Error('商品数据缺失');
  if (order.paidAt || order.consumptionPaidMinor || order.withdrawablePaidMinor) throw new Error('支付记录异常，无法关闭');
  good.stock++;if(good.offShelfReason==='out-of-stock'){good.listingStatus='on-sale';good.offShelfReason='';}moveOrder(order,'CANCELLED',buyerId,'cancelled','核对本机积分未扣款');order.cancelledAt=Date.now();
  if (!write(goodsKey,goods)) throw new Error('演示库存保存失败');
  if (!write(ordersKey,orders)) {write(goodsKey,originalGoods);throw new Error('演示订单保存失败');}
  return true;
}
function requestOrderDispute(id,kind,reason) {
  const orders=getOrders(),order=orders.find(item=>item.id===id);
  if (order && order.buyerId===currentWalletUserId() && order.status==='DISPUTED') return true;
  if (!order || order.buyerId!==currentWalletUserId() || !['WAITING_DELIVERY','DELIVERED'].includes(order.status)) throw new Error('无法申请此订单');
  if (order.disputeStatus==='open') return true;
  if (kind==='refund' && order.status==='WAITING_DELIVERY' && (!order.refundEligibleAt || order.refundEligibleAt>Date.now())) throw new Error('尚未达到退款申请时间');
  if (!['refund','complaint'].includes(kind) || typeof reason!=='string' || !reason.trim() || reason.length>1000) throw new Error('请填写有效原因');
  order.disputeFromStatus=order.status;moveOrder(order,'DISPUTED',currentWalletUserId(),'dispute-open',reason.trim());
  order.disputeStatus='open';order.disputeReason=reason.trim();order.disputeKind=kind;
  if (!write(ordersKey,orders)) throw new Error('演示申请保存失败');
  return true;
}

function requestWithdrawal(amountMinor, requestId) {
  if (!Number.isSafeInteger(amountMinor) || !requestId) return { ok: false, reason: 'invalid' };
  const requests = read(withdrawalsKey, []);
  const duplicate = requests.find((request) => request.id === requestId);
  if (duplicate) {
    if (duplicate.amountMinor !== amountMinor) return { ok: false, reason: 'idempotency-conflict' };
    return { ok: true, request: duplicate, duplicate: true };
  }
  if (amountMinor < 1000) return { ok: false, reason: 'minimum' };
  const wallet = getRawWallet();
  const cooling=read('mini_market_demo_income',[]).filter(lot=>lot.userId===currentWalletUserId() && lot.unlockAt>Date.now()).reduce((n,lot)=>n+lot.remaining,0);
  if (amountMinor > wallet.withdrawablePoints-cooling) return { ok: false, reason: 'insufficient' };
  const feeMinor = calculateWithdrawalFee(amountMinor);
  const request = {
    id: requestId,
    amountMinor,
    feeMinor,
    netMinor: amountMinor - feeMinor,
    status: 'pending',
    createdAt: Date.now(),
    createdAtText: formatPublishTime(Date.now()),
  };
  saveWallet({ ...wallet, withdrawablePoints: wallet.withdrawablePoints - amountMinor, frozenPoints: wallet.frozenPoints + amountMinor });
  requests.unshift(request);
  write(withdrawalsKey, requests);
  return { ok: true, request };
}

function settleWithdrawal(requestId, status) {
  const requests = read(withdrawalsKey, []);
  const request = requests.find((item) => item.id === requestId);
  if (!request || request.status !== 'pending') return false;
  const wallet = getRawWallet();
  if (wallet.frozenPoints < request.amountMinor) return false;
  if (status === 'rejected') {
    saveWallet({ ...wallet, frozenPoints: wallet.frozenPoints - request.amountMinor, withdrawablePoints: wallet.withdrawablePoints + request.amountMinor });
  } else {
    saveWallet({ ...wallet, frozenPoints: wallet.frozenPoints - request.amountMinor });
  }
  request.status = status;
  request.settledAt = Date.now();
  request.settledAtText = formatPublishTime(request.settledAt);
  write(withdrawalsKey, requests);
  return true;
}

function rejectWithdrawal(requestId) {
  return settleWithdrawal(requestId, 'rejected');
}

function completeWithdrawal(requestId) {
  return settleWithdrawal(requestId, 'paid');
}

function getWithdrawals() {
  const requests = read(withdrawalsKey, []);
  return Array.isArray(requests) ? requests : [];
}

function addChatMessage(userId, name, content) {
  if(typeof content!=='string' || !content.trim() || content.length>500)throw new Error('留言限1–500字');
  const chats = getChats();
  let chat = chats.find((item) => item.userId === userId);
  if (!chat) {
    chat = { userId, name, avatar: '/static/chat/avatar-demo.png', messages: [] };
    chats.unshift(chat);
  }
  chat.messages.push({ from: 0, content, time: Date.now() });
  saveChats(chats);
}

function addListing(item) {
  const images=item.images || (item.image ? [item.image] : []);
  if(!Array.isArray(images)||images.length!==1)throw new Error('每个商品只能上传一张图片');
  const profile = getProfile();
  const goods = getStoredGoods();
  const normalized = normalizeGood({
    ...item,
    sellerId: profile ? profile.userId : item.sellerId,
    seller: profile ? profile.nickname : item.seller,
    sellerAvatar: profile ? profile.avatarUrl : item.sellerAvatar,
    createdAt: item.createdAt || Date.now(),
    images: item.images || (item.image ? [item.image] : []),
  });
  goods.unshift(normalized);
  write(goodsKey, goods);
  return normalized;
}

module.exports = {
  seedGoods,
  getWithdrawalPolicy:()=>({minimum:1000,maximum:20000,dailyMaximum:30000,dailyCount:2}),
  getSupportWechat:()=> 'xxxxxxxxx',
  errorToast:error=>wx.showToast({title:error.message || '操作失败',icon:'none'}),
  getGoods,
  getOrders,
  getUserOrders,
  deleteOrder,
  saveOrders,
  getChats,
  saveChats,
  getBalance,
  getTradingBalance: (category='怪物') => { const wallet=getRawWallet(); const cooling=read('mini_market_demo_income',[]).filter(lot=>lot.userId===currentWalletUserId() && lot.unlockAt>Date.now()).reduce((sum,lot)=>sum+lot.remaining,0); return Math.max(wallet.spendablePoints,wallet.withdrawablePoints-cooling)/100; },
  getRules: () => ({...demoOrderRules}),
  getServerNow: () => Date.now(),
  saveBalance,
  getSellerEarnings,
  getProfile,
  saveProfile,
  getWallet:(userId=currentWalletUserId())=>{const wallet=getRawWallet(userId);const cooling=read('mini_market_demo_income',[]).filter(lot=>lot.userId===userId && lot.unlockAt>Date.now()).reduce((n,lot)=>n+lot.remaining,0);return {...wallet,tradingPoints:Math.max(0,wallet.withdrawablePoints-cooling),withdrawablePoints:Math.max(0,wallet.withdrawablePoints-cooling),coolingPoints:cooling};},
  getWithdrawals,
  getCurrentGoods,
  getListingById,
  getMyListings,
  setListingStatus,
  updateListing,
  formatPublishTime,
  addOrder,
  updateOrder,
  shipOrder,
  reserveGood,
  confirmReceipt,
  checkoutGood,
  payOrder,cancelOrder,requestOrderDispute,
  requestWithdrawal,
  rejectWithdrawal,
  completeWithdrawal,
  addChatMessage,
  addListing,
};

// Keep server identities and balances isolated from all local demonstration keys.
if (require('./marketConfig').mode === 'server') module.exports = require('./serverMarket');
