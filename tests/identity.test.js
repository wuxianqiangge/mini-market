const test = require('node:test');
const assert = require('node:assert/strict');
const { isNicknameValid, canRename, hasMarketProfile } = require('../utils/identity');

test('accepts only one to ten Chinese letters, Latin letters, or digits', () => {
  assert.equal(isNicknameValid('怪物A12'), true);
  assert.equal(isNicknameValid('怪物_家'), false);
  assert.equal(isNicknameValid('怪物 甲'), false);
  assert.equal(isNicknameValid(' 怪物'), false);
  assert.equal(isNicknameValid('怪物 '), false);
  assert.equal(isNicknameValid('怪物😀'), false);
  assert.equal(isNicknameValid('甲乙丙丁戊己庚辛壬癸甲'), false);
  assert.equal(isNicknameValid(''), false);
});

test('allows one rename after initial setup only', () => {
  assert.equal(canRename({ nickname: '首个名字', renameCount: 0 }), true);
  assert.equal(canRename({ nickname: '已修改', renameCount: 1 }), false);
  assert.equal(canRename(null), false);
});

test('requires a valid nickname before market actions', () => {
  assert.equal(hasMarketProfile({ nickname: 'Player07' }), true);
  assert.equal(hasMarketProfile({ nickname: '' }), false);
  assert.equal(hasMarketProfile(null), false);
});
