const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
let modalOptions;
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  showToast() {},
  showModal(options) { modalOptions = options; options.success({ confirm: true }); },
  navigateTo() {},
};
global.Page = (definition) => { global.myListingsPageDefinition = definition; };
const market = require('../utils/market');
require('../pages/my/listings/index');

function makePage() {
  return {
    ...global.myListingsPageDefinition,
    data: { ...global.myListingsPageDefinition.data },
    setData(update) { this.data = { ...this.data, ...update }; },
  };
}

test('confirms unlisting, refreshes seller list, and hides the listing from buyers', async () => {
  Object.keys(storage).forEach((key) => delete storage[key]);
  market.saveProfile({ nickname: '卖家7' });
  market.addListing({ id: 'page-unlist', name: '待下架商品', priceMinor: 500, stock: 2, images: ['/fixture-monster.jpg'] });
  const page = makePage();
  await page.onShow();
  assert.equal(page.data.goods[0].actionLabel, '下架');

  page.toggleListing({ currentTarget: { dataset: { id: 'page-unlist' } } });

  await new Promise(resolve=>setImmediate(resolve));
  assert.match(modalOptions.content, /已有订单仍可继续处理/);
  assert.equal(page.data.goods.length, 0);
  assert.equal(page.data.unlistedCount, 1);
  await page.chooseStatus({ currentTarget: { dataset: { status: 'off-shelf' } } });
  assert.equal(page.data.goods[0].listingStatus, 'off-shelf');
  assert.equal(page.data.goods[0].actionLabel, '重新上架');
  assert.equal(market.getCurrentGoods('page-unlist'), undefined);
});
