const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const storage = {};
const toasts = [];
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  removeStorageSync(key) { delete storage[key]; },
  showToast(value) { toasts.push(value); },
  showModal() {},
  navigateTo() {},
};
global.Page = (definition) => { global.releasePageDefinition = definition; };

const market = require('../utils/market');
require('../pages/release/index');

function setupReleasePage() {
  Object.keys(storage).forEach((key) => delete storage[key]);
  toasts.length = 0;
  market.saveProfile({ nickname: '发布者7', avatarUrl: '/avatar.png' });
  const page = {
    ...global.releasePageDefinition,
    data: { ...global.releasePageDefinition.data },
    setData(update) { this.data = { ...this.data, ...update }; },
  };
  page.onLoad();
  page.setData({ title: '小怪物藏品', originFiles: [{ url: '/compressed.jpg', compressed: true }] });
  return page;
}

test('rejects a listing price with more than two decimal places', () => {
  const page = setupReleasePage();
  page.setData({ price: '1.234' });
  page.release();
  assert.equal(market.getGoods().some((good) => good.name === '小怪物藏品'), false);
  assert.match(toasts.at(-1).title, /最多两位小数/);
});

test('publishes a decimal price with seller identity and publish time', () => {
  const page = setupReleasePage();
  page.setData({ price: '1.25', category: '怪物', stock: 1 });
  page.release();
  const good = market.getGoods().find((item) => item.name === '小怪物藏品');
  assert.equal(good.priceMinor, 125);
  assert.equal(good.sellerId, 'local-demo-user');
  assert.equal(good.seller, '发布者7');
  assert.equal(good.sellerAvatar, '/avatar.png');
  assert.equal(typeof good.createdAt, 'number');
  assert.equal(good.condition, undefined);
  assert.equal(good.shipping, undefined);
});

test('offers requested quick prices and a simple example item name', () => {
  const definition = global.releasePageDefinition;
  const markup = fs.readFileSync(path.join(__dirname, '../pages/release/index.wxml'), 'utf8');
  assert.deepEqual(definition.data.quickPrices, ['1', '5', '10', '20']);
  assert.match(markup, /placeholder="例如：土拨鼠"/);
  assert.doesNotMatch(markup, /火焰精灵限定闪卡/);
});
test('editing photo can be removed and replacing selects exactly one photo',async()=>{
 const page=setupReleasePage();page.removePhoto();assert.equal(page.data.originFiles.length,0);
 let chosen,received;global.wx.chooseMedia=options=>{chosen=options;options.success({tempFiles:[{tempFilePath:'/new-photo.jpg'}]});};page.handleSuccess=async event=>{received=event.detail.files;};await page.choosePhoto();assert.equal(chosen.count,1);assert.deepEqual(chosen.mediaType,['image']);assert.equal(received[0].url,'/new-photo.jpg');
 const markup=fs.readFileSync(path.join(__dirname,'../pages/release/index.wxml'),'utf8');assert.match(markup,/更换照片/);assert.match(markup,/删除照片/);assert.match(markup,/class="product-photo"/);
});

test('homepage labels inventory as remaining quantity instead of a multiplier', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/home/index.wxml'), 'utf8');
  assert.match(markup, /剩\s*\{\{item\.stock\}\}\s*件/);
  assert.doesNotMatch(markup, /×\{\{item\.stock\}\}/);
});

test('refuses a saved draft image when its compressed file exceeds the size cap', async () => {
  const page = setupReleasePage();
  global.wx.getImageInfo=o=>o.success({width:640,height:480});
  global.wx.getFileInfo = (options) => options.success({ size: 204801 });
  global.wx.compressImage = (options) => options.success({ tempFilePath: '/still-oversized.jpg' });
  await assert.rejects(page.compressFiles([{ url: '/oversized.jpg', compressed: true }]), /仍超过/);
});

test('recompresses an older saved draft to below the current 50 KB limit', async () => {
  const page = setupReleasePage();
  global.wx.getImageInfo=o=>o.success({width:640,height:480});
  global.wx.getFileInfo = (options) => options.success({ size: options.filePath === '/legacy-large.jpg' ? 70000 : 49999 });
  global.wx.compressImage = (options) => options.success({ tempFilePath: '/recompressed.jpg' });
  global.wx.saveFile = (options) => options.success({ savedFilePath: '/saved-recompressed.jpg' });
  const [file] = await page.compressFiles([{ url: '/legacy-large.jpg', tempFilePath: '/legacy-large.jpg', compressed: true }]);
  assert.equal(file.url, '/saved-recompressed.jpg');
  assert.equal(file.compressed, true);
});

test('loads and updates an owned listing through the edit form', () => {
  const page = setupReleasePage();
  const good = market.addListing({ id: 'edit-form', name: '编辑前', priceMinor: 100, stock: 1, image: '/old.jpg', category: '怪物', desc: '原描述' });
  page.onLoad({ id: good.id });
  assert.equal(page.data.isEditing, true);
  assert.equal(page.data.title, '编辑前');
  page.setData({ title: '编辑之后', price: '2.5', stock: 4, desc: '新描述', originFiles: [{ url: '/replacement.jpg', compressed: true }] });
  page.release();

  const updated = market.getCurrentGoods(good.id);
  assert.equal(updated.name, '编辑之后');
  assert.equal(updated.priceMinor, 250);
  assert.equal(updated.stock, 4);
  assert.equal(updated.desc, '新描述');
  assert.deepEqual(updated.images, ['/replacement.jpg']);
  assert.equal(market.getMyListings().filter((item) => item.id === good.id).length, 1);
});
