const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  setNavigationBarTitle() {},
  nextTick(callback) { callback(); },
};
global.Page = (definition) => { global.chatPageDefinition = definition; };

const market = require('../utils/market');
require('../pages/chat/index');

test('uses the saved profile avatar for outgoing chat messages', () => {
  market.saveProfile({ nickname: '聊天用户', avatarUrl: '/profile/avatar.png' });
  const page = {
    ...global.chatPageDefinition,
    data: { ...global.chatPageDefinition.data, input: '你好' },
    setData(update) { this.data = { ...this.data, ...update }; },
  };
  page.onLoad({ userId: 'seller-1', name: '卖家' });
  assert.equal(page.data.currentAvatar, '/profile/avatar.png');
  page.setData({ input: '你好' });
  page.sendMessage();
  assert.equal(page.data.currentAvatar, '/profile/avatar.png');
  assert.equal(market.getChats()[0].messages.at(-1).content, '你好');
});
