const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
const navigations = [];
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  navigateTo(value) { navigations.push(value); },
};

const market = require('../utils/market');
const { requireMarketProfile, isOwnListing } = require('../utils/marketAccess');

test('routes a user without a nickname to first-time setup and blocks the action', () => {
  assert.equal(requireMarketProfile('/pages/release/index'), false);
  assert.deepEqual(navigations, [{ url: '/pages/profile/setup?returnTo=%2Fpages%2Frelease%2Findex' }]);
});

test('allows market actions after a valid profile is saved', () => {
  market.saveProfile({ nickname: 'Buyer7' });
  navigations.length = 0;
  assert.equal(requireMarketProfile('/pages/goods/index?id=m1'), true);
  assert.deepEqual(navigations, []);
});

test('identifies own listings by stable seller ID rather than mutable nickname', () => {
  assert.equal(isOwnListing({ sellerId: 'local-demo-user', seller: '旧昵称' }, { userId: 'local-demo-user', nickname: '新昵称' }), true);
  assert.equal(isOwnListing({ sellerId: 'another-user', seller: '卖家' }, { userId: 'local-demo-user', nickname: '新昵称' }), false);
});
