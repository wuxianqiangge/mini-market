const nicknamePattern = /^[\u3400-\u9fff\uf900-\ufaffA-Za-z0-9]+$/;

function isNicknameValid(value) {
  if (typeof value !== 'string') return false;
  return Array.from(value).length > 0
    && Array.from(value).length <= 10
    && nicknamePattern.test(value);
}

function canRename(profile) {
  return Boolean(profile && isNicknameValid(profile.nickname) && profile.renameCount === 0);
}

function hasMarketProfile(profile) {
  return Boolean(profile && isNicknameValid(profile.nickname));
}

module.exports = { isNicknameValid, canRename, hasMarketProfile };
