const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
const events = [];
global.wx = {
  getStorageSync(key) { return storage[key] === undefined ? '' : storage[key]; },
  setStorageSync(key, value) { storage[key] = value; },
  removeStorageSync(key) { delete storage[key]; },
  showToast(value) { events.push(['toast', value]); },
  redirectTo(value) { events.push(['redirect', value]); },
  navigateBack(value) { events.push(['back', value]); },
  switchTab(value) { events.push(['tab', value]); },
};
let pageDefinition;
global.Page = (definition) => { pageDefinition = definition; };

const market = require('../utils/market');
require('../pages/profile/setup');

function newPage(options = {}, preserveStorage = false) {
  if (!preserveStorage) Object.keys(storage).forEach((key) => delete storage[key]);
  events.length = 0;
  const page = {
    ...pageDefinition,
    data: { ...pageDefinition.data },
    setData(update) { this.data = { ...this.data, ...update }; },
  };
  page.onLoad(options);
  page.setData({serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,publicProfile:true});
  return page;
}

test('rejects an invalid first nickname without saving or leaving setup', () => {
  const page = newPage({ returnTo: '/pages/home/index' });
  page.handleNicknameInput({ detail: { value: '怪物_家' } });
  page.submitProfile();
  assert.equal(market.getProfile(), null);
  assert.equal(events.some(([type]) => type === 'redirect' || type === 'back'), false);
});

test('saves a selected avatar and valid nickname then returns to the requested page', async () => {
  const page = newPage({ returnTo: encodeURIComponent('/pages/home/index') });
  page.handleAvatarChoose({ detail: { avatarUrl: '/tmp/user-avatar.png' } });
  page.handleNicknameInput({ detail: { value: '怪物Buyer7' } });
  await page.submitProfile();
  assert.equal(market.getProfile().nickname, '怪物Buyer7');
  assert.equal(market.getProfile().avatarUrl, '/tmp/user-avatar.png');
  assert.deepEqual(events.at(-1), ['tab', { url: '/pages/home/index' }]);
});

test('allows exactly one nickname change after the initial setup', () => {
  Object.keys(storage).forEach((key) => delete storage[key]);
  market.saveProfile({ nickname: '初始名字', avatarUrl: '/avatar.png' });
  let page = newPage({ mode: 'edit' }, true);
  page.handleNicknameInput({ detail: { value: '改名一次' } });
  page.submitProfile();
  assert.equal(market.getProfile().nickname, '改名一次');
  assert.equal(market.getProfile().renameCount, 1);

  page = newPage({ mode: 'edit' }, true);
  page.handleNicknameInput({ detail: { value: '不许再改' } });
  page.submitProfile();
  assert.equal(market.getProfile().nickname, '改名一次');
});

test('nickname rename limit does not prevent changing the avatar', async()=>{
 Object.keys(storage).forEach(key=>delete storage[key]);market.saveProfile({nickname:'初始',avatarUrl:'/old.png'});market.saveProfile({nickname:'已改名',avatarUrl:'/old.png'});
 const page=newPage({mode:'edit'},true);assert.equal(page.data.canChangeName,false);page.handleAvatarChoose({detail:{avatarUrl:'/new.png'}});await page.submitProfile();assert.equal(market.getProfile().avatarUrl,'/new.png');assert.equal(market.getProfile().nickname,'已改名');assert.equal(market.getProfile().renameCount,1);
});
