Page(require('../../utils/homeSharing')('pages/commissions/hall',{
 onLoad(){this.openBounty();},
 openBounty(){wx.switchTab({url:'/pages/bounty/index'});},
}));
