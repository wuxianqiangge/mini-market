const market = require('./market');
const { hasMarketProfile } = require('./identity');

function requireMarketProfile(returnTo) {
  if (hasMarketProfile(market.getProfile())) return true;
  wx.navigateTo({
    url: `/pages/profile/setup?returnTo=${encodeURIComponent(returnTo || '/pages/home/index')}`,
  });
  return false;
}

function requireTradingProfile(returnTo) {
  if(!requireMarketProfile(returnTo))return false;
  const profile=market.getProfile();
  if(market.isServer&&!market.hasAcceptedLegal?.()){wx.navigateTo({url:'/pages/profile/setup?returnTo='+encodeURIComponent(returnTo||'/pages/home/index')});return false;}
  if(!market.isServer || !profile.phoneRequired || profile.phoneBound)return true;
  wx.navigateTo({url:'/pages/profile/setup?mode=edit&returnTo='+encodeURIComponent(returnTo || '/pages/home/index')});
  return false;
}
function isOwnListing(good, profile) {
  return Boolean(good && profile && good.sellerId && profile.userId && good.sellerId === profile.userId);
}

module.exports = { requireMarketProfile, requireTradingProfile, isOwnListing };
