const test = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs');

const storage = {};
const toasts = [];
let latestModal;
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  removeStorageSync(key) { delete storage[key]; },
  showToast(value) { toasts.push(value); },
  showModal(value) { latestModal = value; },
};
global.Page = (definition) => { global.pointsPageDefinition = definition; };

const market = require('../utils/market');
require('../pages/points/index');

function newPointsPage(legacySellerEarnings = 0) {
  Object.keys(storage).forEach((key) => delete storage[key]);
  storage.mini_market_points = 0;
  storage.mini_market_seller_earnings = legacySellerEarnings;
  toasts.length = 0;
  latestModal = null;
  const page = {
    ...global.pointsPageDefinition,
    data: { ...global.pointsPageDefinition.data },
    setData(update) { this.data = { ...this.data, ...update }; },
  };
  page.onShow();
  return page;
}

test('previews the fifteen percent fee and net payout before submitting', () => {
  const page = newPointsPage();
  page.onWithdrawalAmount({ detail: { value: '10' } });
  assert.equal(page.data.withdrawFee, '1.5');
  assert.equal(page.data.withdrawNet, '8.5');
});

test('moves requested points to frozen after user confirms local demo application', () => {
  const page = newPointsPage(12);
  page.onWithdrawalAmount({ detail: { value: '10' } });
  page.submitWithdrawal();
  assert.match(latestModal.content, /15%（1\.5 分）/);
  latestModal.success({ confirm: true });
  assert.equal(market.getWallet().withdrawablePoints, 200);
  assert.equal(market.getWallet().frozenPoints, 1000);
  assert.equal(market.getWithdrawals()[0].netMinor, 850);
});

test('rejects withdrawal requests below ten points', () => {
  const page = newPointsPage();
  page.onWithdrawalAmount({ detail: { value: '9.99' } });
  page.submitWithdrawal();
  assert.equal(latestModal, null);
  assert.match(toasts.at(-1).title, /至少 10 分/);
});

test('wallet has no recharge pack, arbitrary amount top-up or callable recharge action in either mode',()=>{
 const template=fs.readFileSync(require.resolve('../pages/points/index.wxml'),'utf8');
 assert.doesNotMatch(template,/bindtap="recharge"|选择积分包|rechargeAmount/);
 assert.equal(global.pointsPageDefinition.recharge,undefined);
 assert.equal(global.pointsPageDefinition.data.packs,undefined);
});

test('wallet explains direct order settlement instead of prompting recharge',()=>{
 const template=fs.readFileSync(require.resolve('../pages/points/index.wxml'),'utf8');
 assert.match(template,/订单结算/);
 assert.doesNotMatch(template,/充值不扣款|充值暂未开放/);
});

test('withdrawable points use the requested label and cooling income is shown separately',()=>{
 const template=fs.readFileSync(require.resolve('../pages/points/index.wxml'),'utf8');
 assert.ok(template.includes('可提现积分（也可用于交易）'));
 assert.ok(!template.includes('交易可用积分'));
 assert.ok(template.includes('wx:if="{{coolingMinor>0}}"'));
 assert.ok(template.includes('冷静期内积分：{{cooling}}'));
});
