const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
};
const searches = require('../utils/searchStats');

test('counts searches and returns at most six terms in descending popularity', () => {
  searches.recordSearch('土拨鼠');
  searches.recordSearch('手办');
  searches.recordSearch(' 土拨鼠 ');
  searches.recordSearch('徽章');
  searches.recordSearch('宠物蛋');
  searches.recordSearch('卡片');
  searches.recordSearch('玩偶');
  searches.recordSearch('其他');

  assert.deepEqual(searches.getPopularSearches(), ['土拨鼠', '手办', '徽章', '宠物蛋', '卡片', '玩偶']);
});

test('ignores empty searches and reports the local popularity scope', () => {
  searches.recordSearch('  ');
  assert.equal(searches.getPopularSearches().length, 6);
  assert.equal(searches.POPULAR_SEARCH_SCOPE, 'local');
});
