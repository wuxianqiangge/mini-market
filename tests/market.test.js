const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  removeStorageSync(key) { delete storage[key]; },
};

const market = require('../utils/market');

test('deleting a completed order hides it only for the requesting participant and retains ledger data', () => {
  resetStorage();
  market.saveProfile({ nickname: '买家7' });
  storage.mini_market_orders = [{ id: 'delete-done', buyerId: 'local-demo-user', sellerId: 'seller-1', status: 'completed', priceMinor: 500, createdAt: Date.now() }];
  const before = market.getWallet();
  assert.equal(market.deleteOrder('delete-done', 'unrelated'), false);
  assert.equal(market.deleteOrder('delete-done', 'local-demo-user'), true);
  assert.equal(market.getUserOrders('local-demo-user', 'buyer').length, 0);
  assert.equal(market.getUserOrders('seller-1', 'seller').length, 1);
  assert.equal(market.getOrders().length, 1);
  assert.deepEqual(market.getWallet(), before);
});

test('unfinished orders cannot be deleted', () => {
  resetStorage();
  storage.mini_market_orders = [{ id: 'delete-pending', buyerId: 'local-demo-user', sellerId: 'seller-1', status: 'pending', priceMinor: 500, createdAt: Date.now() }];
  assert.equal(market.deleteOrder('delete-pending', 'local-demo-user'), false);
  assert.equal(market.getUserOrders('local-demo-user', 'buyer').length, 1);
});

test('buying an active product preserves other off-shelf product records', () => {
  resetStorage();
  market.saveProfile({ nickname: '买家7' });
  storage.mini_market_goods = [
    { id: 'hidden-product', name: '已下架', sellerId: 'seller-1', listingStatus: 'off-shelf', priceMinor: 100, stock: 2 },
    { id: 'active-product', name: '在售', sellerId: 'seller-1', listingStatus: 'on-sale', priceMinor: 100, stock: 2 },
  ];
  assert.equal(market.checkoutGood('active-product', 'preserve-hidden-order').ok, true);
  assert.equal(market.getListingById('hidden-product').listingStatus, 'off-shelf');
});

function resetStorage() {
  Object.keys(storage).forEach((key) => delete storage[key]);
}

test('migrates legacy point and seller earnings into separate wallet buckets', () => {
  resetStorage();
  storage.mini_market_points = 12;
  storage.mini_market_seller_earnings = 3;
  assert.deepEqual(market.getWallet(), {
    spendablePoints: 1200,
    frozenPoints: 0,
    withdrawablePoints: 300,tradingPoints:300,coolingPoints:0,
    totalPoints: 1500,
  });
});

test('stores the user profile and one-time rename count', () => {
  resetStorage();
  market.saveProfile({ nickname: 'Player07', avatarUrl: '/avatar.png', renameCount: 0 });
  assert.equal(market.getProfile().nickname, 'Player07');
});

test('withdrawal moves points to frozen and charges a fifteen percent fee', () => {
  resetStorage();
  storage.mini_market_points = 0;
  storage.mini_market_seller_earnings = 20;
  const result = market.requestWithdrawal(1000, 'w-1');
  assert.equal(result.ok, true);
  assert.deepEqual(market.getWallet(), {
    spendablePoints: 0,
    frozenPoints: 1000,
    withdrawablePoints: 1000,tradingPoints:1000,coolingPoints:0,
    totalPoints: 2000,
  });
  assert.equal(result.request.amountMinor, 1000);
  assert.equal(result.request.feeMinor, 150);
  assert.equal(result.request.netMinor, 850);
});

test('rejects withdrawals below ten points or above available balance', () => {
  resetStorage();
  storage.mini_market_points = 0;
  storage.mini_market_seller_earnings = 50;
  assert.equal(market.requestWithdrawal(999, 'w-low').reason, 'minimum');
  assert.equal(market.requestWithdrawal(5001, 'w-high').reason, 'insufficient');
});

test('duplicate withdrawal IDs do not freeze points twice and rejection refunds once', () => {
  resetStorage();
  storage.mini_market_points = 0;
  storage.mini_market_seller_earnings = 20;
  const first = market.requestWithdrawal(1000, 'w-duplicate');
  const again = market.requestWithdrawal(1000, 'w-duplicate');
  assert.equal(again.request.id, first.request.id);
  assert.equal(market.getWallet().frozenPoints, 1000);
  assert.equal(market.rejectWithdrawal('w-duplicate'), true);
  assert.equal(market.rejectWithdrawal('w-duplicate'), false);
  assert.equal(market.getWallet().withdrawablePoints, 2000);
  assert.equal(market.getWallet().frozenPoints, 0);
});

test('completed withdrawal removes frozen points once', () => {
  resetStorage();
  storage.mini_market_points = 0;
  storage.mini_market_seller_earnings = 20;
  market.requestWithdrawal(1000, 'w-done');
  assert.equal(market.completeWithdrawal('w-done'), true);
  assert.equal(market.completeWithdrawal('w-done'), false);
  assert.equal(market.getWallet().totalPoints, 1000);
});

test('normalizes persisted listing fields and removes legacy condition and shipping data', () => {
  resetStorage();
  storage.mini_market_goods = [{
    id: 'legacy',
    name: '旧商品',
    category: '龙族',
    price: 12.34,
    priceMinor: 1234,
    seller: '旧卖家',
    condition: '九成新',
    shipping: 'free',
    stock: 1,
    image: '/old.png',
    createdAt: 123,
  }];
  const [good] = market.getGoods();
  assert.equal(good.category, '怪物');
  assert.equal(good.priceMinor, 1234);
  assert.equal(good.createdAt, 123);
  assert.equal(good.condition, undefined);
  assert.equal(good.shipping, undefined);
  assert.equal(storage.mini_market_goods[0].condition, undefined);
  assert.equal(storage.mini_market_goods[0].shipping, undefined);
});

test('uses the current profile identity and publication time for a new listing', () => {
  resetStorage();
  market.saveProfile({ nickname: '新卖家', avatarUrl: '/new-avatar.png' });
  const good = market.addListing({ id: 'mine', name: '我发布的怪物', category: '怪物', priceMinor: 150, stock: 1, images: ['/fixture-monster.jpg'] });
  assert.equal(good.sellerId, 'local-demo-user');
  assert.equal(good.seller, '新卖家');
  assert.equal(good.sellerAvatar, '/new-avatar.png');
  assert.equal(good.priceMinor, 150);
  assert.equal(typeof good.createdAt, 'number');
  assert.match(good.createdAtText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test('lists the current seller\'s listings and only allows that seller to edit them', () => {
  resetStorage();
  market.saveProfile({ nickname: '发布者7', avatarUrl: '/avatar.png' });
  market.addListing({ id: 'mine-edit', name: '旧名称', priceMinor: 500, stock: 2, image: '/old.png', category: '怪物', desc: '旧描述' });
  storage.mini_market_goods.push({ id: 'other-edit', name: '别人的商品', sellerId: 'other-user', seller: '其他人', priceMinor: 100, stock: 1, image: '/other.png', category: '其他' });

  assert.deepEqual(market.getMyListings().map((item) => item.id), ['mine-edit']);
  assert.equal(market.updateListing('mine-edit', { name: '新名称', priceMinor: 750, stock: 3, image: '/new.png' }).name, '新名称');
  assert.equal(market.updateListing('other-edit', { name: '越权修改' }), null);
  assert.equal(market.getCurrentGoods('other-edit').name, '别人的商品');
  assert.deepEqual(market.getCurrentGoods('mine-edit').images, ['/new.png']);
});

test('migrates older locally published listing IDs into the active seller account', () => {
  resetStorage();
  market.saveProfile({ nickname: '老卖家' });
  storage.mini_market_goods = [{ id: 'u12345', name: '旧版自发布商品', seller: '老卖家', category: '怪物', price: 1, stock: 1, image: '/old.png' }];
  assert.equal(market.getMyListings()[0].name, '旧版自发布商品');
});

test('unlisting hides a product from buyers but preserves it for its owner and keeps old orders', () => {
  resetStorage();
  market.saveProfile({ nickname: '卖家7' });
  market.addListing({ id: 'switch-listing', name: '可下架商品', priceMinor: 500, stock: 2, image: '/image.png' });
  storage.mini_market_orders = [{ id: 'existing-order', goodId: 'switch-listing', sellerId: 'local-demo-user', buyerId: 'buyer-1', status: 'pending', role: 'buyer', priceMinor: 500, price: 5, createdAt: Date.now() }];

  assert.equal(market.getCurrentGoods('switch-listing').id, 'switch-listing');
  assert.equal(market.setListingStatus('switch-listing', 'off-shelf', 'local-demo-user'), true);
  assert.equal(market.getGoods().some((good) => good.id === 'switch-listing'), false);
  assert.equal(market.getCurrentGoods('switch-listing'), undefined);
  assert.equal(market.getMyListings()[0].listingStatus, 'off-shelf');
  assert.equal(market.getOrders()[0].id, 'existing-order');
  assert.equal(market.getUserOrders('local-demo-user', 'seller')[0].id, 'existing-order');
});

test('only the listing owner can toggle it and sold-out listings cannot be relisted', () => {
  resetStorage();
  market.saveProfile({ nickname: '卖家7' });
  market.addListing({ id: 'owner-only', name: '自有商品', priceMinor: 500, stock: 1, image: '/image.png' });

  assert.equal(market.setListingStatus('owner-only', 'off-shelf', 'someone-else'), false);
  assert.equal(market.setListingStatus('owner-only', 'off-shelf', 'local-demo-user'), true);
  storage.mini_market_goods[0].stock = 0;
  assert.equal(market.setListingStatus('owner-only', 'on-sale', 'local-demo-user'), false);
  assert.equal(market.getMyListings()[0].listingStatus, 'off-shelf');
});

test('checkout debits decimal points and reserves stock exactly once', () => {
  resetStorage();
  market.saveProfile({ nickname: 'Buyer7' });
  storage.mini_market_points = 5;
  storage.mini_market_goods = [{ id: 'buy-me', name: '小商品', category: '怪物', price: 1.25, priceMinor: 125, seller: 'Other', sellerId: 'another-user', stock: 2, image: '/item.png', tags: [] }];
  const first = market.checkoutGood('buy-me', 'order-1');
  assert.equal(first.ok, true);
  assert.equal(first.order.priceMinor, 125);
  assert.equal(market.getWallet().spendablePoints,500);
  assert.equal(market.payOrder('order-1','CONSUMPTION').ok,true);
  assert.equal(market.getWallet().spendablePoints, 375);
  assert.equal(market.getCurrentGoods('buy-me').stock, 1);
  const duplicate = market.checkoutGood('buy-me', 'order-1');
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.order.id,'order-1');
  market.payOrder('order-1','CONSUMPTION');
  assert.equal(market.getWallet().spendablePoints, 375);
  assert.equal(market.getCurrentGoods('buy-me').stock, 1);
  assert.equal(market.getOrders().length, 1);
});

test('makes an order discoverable in both the buyer and listing seller order views', () => {
  resetStorage();
  market.saveProfile({ nickname: '买家7' });
  storage.mini_market_points = 20;
  storage.mini_market_goods = [{ id: 'seller-good', name: '卖家商品', category: '怪物', price: 2, priceMinor: 200, seller: '卖家A', sellerId: 'seller-account', stock: 1, image: '/item.png', tags: [] }];
  assert.equal(market.checkoutGood('seller-good', 'buyer-seller-order').ok, true);

  const buyerOrders = market.getUserOrders('local-demo-user', 'buyer');
  const sellerOrders = market.getUserOrders('seller-account', 'seller');
  assert.equal(buyerOrders[0].counterpartyName, '卖家A');
  assert.equal(sellerOrders[0].counterpartyName, '买家7');
  assert.equal(sellerOrders[0].id, 'buyer-seller-order');
  assert.equal(market.getUserOrders('unrelated-user', 'seller').length, 0);
  assert.equal(market.shipOrder('buyer-seller-order', 'local-demo-user'), false);
  market.payOrder('buyer-seller-order','CONSUMPTION');
  assert.equal(market.shipOrder('buyer-seller-order','seller-account',{game:'游戏',gameServer:'一区',recipient:'买家',description:'交付完毕'}).status,'DELIVERED');
  assert.equal(market.confirmReceipt('buyer-seller-order', 'seller-account'), false);
  assert.equal(market.confirmReceipt('buyer-seller-order', 'local-demo-user'), true);
});

test('holds sale points under the seller until receipt confirmation releases them', () => {
  resetStorage();
  market.saveProfile({ nickname: 'Buyer7' });
  storage.mini_market_points = 5;
  storage.mini_market_goods = [{ id: 'escrow-good', name: '小商品', category: '怪物', price: 1.25, priceMinor: 125, seller: 'Other', sellerId: 'another-user', stock: 1, image: '/item.png', tags: [] }];
  const result = market.checkoutGood('escrow-good', 'escrow-order');
  assert.equal(result.ok, true);
  market.payOrder('escrow-order','CONSUMPTION');
  assert.equal(market.getWallet().spendablePoints, 375);
  assert.equal(market.getWallet('another-user').frozenPoints, 125);
  assert.equal(market.shipOrder('escrow-order','another-user',{game:'游戏',gameServer:'一区',recipient:'买家',description:'交付完毕'}).status,'DELIVERED');
  assert.equal(market.confirmReceipt('escrow-order'), true);
  assert.equal(market.getWallet('another-user').frozenPoints, 0);
  assert.equal(market.getWallet('another-user').withdrawablePoints,0);
  assert.equal(market.getWallet('another-user').tradingPoints,0);
  assert.equal(market.getWallet('another-user').coolingPoints,125);
  assert.equal(market.confirmReceipt('escrow-order'), false);
});

test('checkout rejects own listings and insufficient points without changing state', () => {
  resetStorage();
  market.saveProfile({ nickname: 'Seller7' });
  storage.mini_market_points = 1;
  storage.mini_market_goods = [{ id: 'mine', name: '我的商品', category: '怪物', price: 1, priceMinor: 100, sellerId: 'local-demo-user', stock: 1, image: '/item.png', tags: [] }, { id: 'too-costly', name: '贵商品', category: '其他', price: 2, priceMinor: 200, sellerId: 'another-user', stock: 1, image: '/item.png', tags: [] }];
  assert.equal(market.checkoutGood('mine', 'own-order').reason, 'own-listing');
  assert.equal(market.checkoutGood('too-costly', 'poor-order').reason, 'insufficient');
  assert.equal(market.getWallet().spendablePoints, 100);
  assert.equal(market.getCurrentGoods('mine').stock, 1);
  assert.equal(market.getCurrentGoods('too-costly').stock, 1);
  assert.equal(market.getOrders().length, 0);
});

test('does not credit seller proceeds when matching escrow points are absent', () => {
  resetStorage();
  market.saveProfile({ nickname: 'Seller7' });
  market.addOrder({ id: 'shipped-no-escrow', sellerId: 'local-demo-user', priceMinor: 1000, status: 'shipped' });
  assert.equal(market.confirmReceipt('shipped-no-escrow'), false);
  assert.equal(market.getWallet().withdrawablePoints, 0);
  assert.equal(market.getOrders()[0].status, 'DELIVERED');
});

test('migrates stored orders away from condition and shipping fields', () => {
  resetStorage();
  storage.mini_market_orders = [{ id: 'legacy-order', price: 2.5, status: 'pending', condition: '旧成色', shipping: 'free' }];
  const [order] = market.getOrders();
  assert.equal(order.priceMinor, 250);
  assert.equal(order.condition, undefined);
  assert.equal(order.shipping, undefined);
  assert.equal(storage.mini_market_orders[0].condition, undefined);
  assert.equal(storage.mini_market_orders[0].shipping, undefined);
});

test('demo cooling income is excluded from trading and withdrawal until mature', () => {
  resetStorage();
  storage.mini_market_points=0;
  market.saveProfile({nickname:'买家7'});
  storage.mini_market_seller_earnings=30;
  storage.mini_market_demo_income=[{userId:'local-demo-user',remaining:2000,unlockAt:Date.now()+86400000}];
  assert.equal(market.getWallet().tradingPoints,1000);
  assert.equal(market.getWallet().withdrawablePoints,1000);
  assert.equal(market.getWallet().coolingPoints,2000);
  assert.equal(market.requestWithdrawal(1500,'cooling-withdraw').ok,false);
  storage.mini_market_demo_income[0].unlockAt=Date.now()-1;
  assert.equal(market.getWallet().withdrawablePoints,3000);
  assert.equal(market.getWallet().totalPoints,3000);
});

test('demo rejects cooling income purchases and permits payment after maturity', () => {
  resetStorage();market.saveProfile({nickname:'买家7'});
  storage.mini_market_points=0;
  storage.mini_market_seller_earnings=30;
  storage.mini_market_demo_income=[{userId:'local-demo-user',remaining:2000,unlockAt:Date.now()+86400000}];
  storage.mini_market_goods=[{id:'cool-other',name:'其他商品',category:'其他',sellerId:'seller-2',priceMinor:1500,stock:1}];
  assert.equal(market.checkoutGood('cool-other','cool-other-order').ok,true);
  assert.equal(market.getTradingBalance(),10);
  assert.throws(()=>market.payOrder('cool-other-order','WITHDRAWABLE'),/余额不足/);
  assert.equal(market.getWallet().tradingPoints,1000);
  assert.equal(market.getWallet().coolingPoints,2000);
  storage.mini_market_demo_income[0].unlockAt=Date.now()-1;
  assert.equal(market.getTradingBalance(),30);
  assert.equal(market.payOrder('cool-other-order','WITHDRAWABLE').ok,true);
  assert.equal(market.getWallet().tradingPoints,1500);
  assert.equal(market.getWallet().coolingPoints,0);
});


test('zero stock is automatically unlisted and legacy zero stock does not remain in public catalog',()=>{
 resetStorage();market.saveProfile({nickname:'Buyer7'});market.saveBalance(10);
 storage.mini_market_goods=[{id:'auto-empty',name:'土拨鼠',category:'怪物',priceMinor:100,stock:1,sellerId:'other'}];
 const result=market.checkoutGood('auto-empty','auto-empty-order');assert.equal(result.ok,true);assert.equal(market.getGoods().some(g=>g.id==='auto-empty'),false);
 assert.equal(storage.mini_market_goods[0].listingStatus,'off-shelf');assert.equal(storage.mini_market_goods[0].offShelfReason,'out-of-stock');
 market.cancelOrder('auto-empty-order');assert.equal(market.getCurrentGoods('auto-empty').stock,1);
 storage.mini_market_goods=[{id:'legacy-empty',name:'空库存',category:'其他',priceMinor:100,stock:0,listingStatus:'on-sale'}];assert.equal(market.getGoods().length,0);assert.equal(storage.mini_market_goods[0].listingStatus,'off-shelf');
});
test('releasing a reservation does not reopen manually unlisted goods',()=>{
 resetStorage();market.saveProfile({nickname:'Buyer7'});market.saveBalance(10);
 storage.mini_market_goods=[{id:'auto-manual',name:'土拨鼠',category:'怪物',priceMinor:100,stock:1,sellerId:'other'}];
 market.checkoutGood('auto-manual','auto-manual-order');storage.mini_market_profile.userId='other';assert.equal(market.setListingStatus('auto-manual','off-shelf','other'),true);storage.mini_market_profile.userId='local-demo-user';market.cancelOrder('auto-manual-order');assert.equal(market.getGoods().some(g=>g.id==='auto-manual'),false);assert.equal(storage.mini_market_goods[0].stock,1);assert.equal(storage.mini_market_goods[0].offShelfReason,'manual');
});
