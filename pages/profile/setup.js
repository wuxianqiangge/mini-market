const market = require('../../utils/market');
const { isNicknameValid, canRename } = require('../../utils/identity');
const { compressLocalImage } = require('../../utils/imageCompression');
const config = require('../../utils/marketConfig');
const legal=require('../../shared/legalPolicy');

Page(require('../../utils/homeSharing')('pages/profile/setup',require('../../utils/serverPage')({
  data: {
    operatorName:legal.operator,
    avatarUrl: '/static/avatar1.png',
    nickname: '',
    nicknameValid: false,
    isEditing: false,
    canChangeName: true,
    saving: false,
    bindingPhone:false,phoneBound:false,phoneMasked:'',phoneRequired:false,isServer:Boolean(market.isServer),
    restoring:true,restoreFailed:false,existingAccount:false,returnTo: '',serviceAccepted:false,privacyAccepted:false,adultConfirmed:false,publicProfile:false,phoneConsent:false,legalNeeded:true,legalVersion:legal.version,
  },

  async onLoad(options = {}) {
    const generation=this.restoreGeneration=(this.restoreGeneration||0)+1;this.setupHidden=false;this.restoreDeferred=false;
    const current=()=>generation===this.restoreGeneration&&!this.setupHidden&&!this.setupDisposed;
    this.setupOptions=options;
    this.setData({restoring:!!market.isServer,restoreFailed:false});
    if(market.isServer&&!market.hasSession?.()&&market.restoreLogin){
      try{await market.restoreLogin();}catch(error){if(!current())return;if(error.code!=='REGISTRATION_REQUIRED'){this.setData({restoring:false,restoreFailed:true});market.errorToast(error);return;}}
    }
    if(!current())return;
    const profile = market.getProfile();
    let returnTo='';try{returnTo=options.returnTo?decodeURIComponent(options.returnTo):'';}catch{}
    if (options.mode === 'edit' && !profile) {
      wx.showToast({ title: '请先设置资料', icon: 'none' });
      wx.navigateBack({ delta: 1 });
      return;
    }
    this.setData({
      avatarUrl: (profile && profile.avatarUrl) || '/static/avatar1.png',
      nickname: (profile && profile.nickname) || '',
      nicknameValid: Boolean(profile && isNicknameValid(profile.nickname)),
      isEditing: options.mode === 'edit',
      canChangeName: !profile || canRename(profile),
      legalNeeded:market.isServer?!market.hasAcceptedLegal?.():true,publicProfile:!!profile?.publicProfileApproved,
      restoring:false,existingAccount:!!profile,returnTo,phoneBound:!!profile?.phoneBound,phoneMasked:profile?.phoneMasked || '',phoneRequired:!!profile?.phoneRequired,
    });
    if(market.isServer&&profile?.nickname&&!this.data.legalNeeded&&options.mode!=='edit'&&(!profile.phoneRequired||profile.phoneBound))this.returnToPreviousPage();
  },
  onHide(){this.setupHidden=true;this.restoreGeneration=(this.restoreGeneration||0)+1;if(this.data.restoring)this.restoreDeferred=true;},
  onShow(){this.setupHidden=false;if(this.restoreDeferred&&!this.setupDisposed)return this.onLoad(this.setupOptions||{});},
  onUnload(){this.setupDisposed=true;this.onHide();},
  retryRestore(){return this.onLoad(this.setupOptions||{});},

  async authorizePhone(event) {
    if(this.data.bindingPhone)return;
    if(this.data.legalNeeded||!this.data.phoneConsent){wx.showToast({title:'请先完成账户确认并勾选手机号用途说明',icon:'none'});return;}
    const code=event.detail?.code;
    if(!code){wx.showToast({title:'未授权手机号，可继续浏览',icon:'none'});return;}
    this.setData({bindingPhone:true});
    try{const result=await market.bindPhone({code,phoneConsent:true,privacyVersion:legal.version});this.setData(result);wx.showToast({title:'手机号已绑定',icon:'success'});}
    catch(error){market.errorToast(error);}finally{this.setData({bindingPhone:false});}
  },
  handleAvatarChoose(event) {
    if (this.data.saving) return;
    const avatarUrl = event.detail && event.detail.avatarUrl;
    if (avatarUrl) this.setData({ avatarUrl });
  },

  handleNicknameInput(event) {
    const nickname = (event.detail && event.detail.value) || '';
    this.setData({ nickname, nicknameValid: isNicknameValid(nickname) });
  },

  async submitProfile() {
    if (this.data.saving) return;
    if(this.data.legalNeeded&&(!this.data.serviceAccepted||!this.data.privacyAccepted||!this.data.adultConfirmed)){wx.showToast({title:'请分别勾选两份协议并确认年满18周岁',icon:'none'});return;}
    if (this.data.publicProfile&&!isNicknameValid(this.data.nickname)) {
      wx.showToast({ title: '昵称限 10 字内汉字、字母或数字', icon: 'none' });
      return;
    }
    const profile = market.getProfile();
    if (this.data.publicProfile&&this.data.isEditing && !canRename(profile) && this.data.nickname!==profile.nickname) {
      wx.showToast({ title: '昵称只能修改一次', icon: 'none' });
      return;
    }
    this.setData({ saving: true });
    let saved;
    try {
      if(this.data.legalNeeded&&market.isServer){await market.confirmLegal({serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:legal.version,privacyVersion:legal.version});this.setData({legalNeeded:false,phoneRequired:!!market.getProfile()?.phoneRequired,phoneBound:!!market.getProfile()?.phoneBound});getApp().onShow?.({path:this.route});}
      let avatarUrl = this.data.publicProfile?this.data.avatarUrl:'/static/avatar1.png';
      if (this.data.publicProfile&&market.isServer&&!avatarUrl.startsWith('/static/')&&!avatarUrl.startsWith(`${config.baseUrl}/images/`)) {
        avatarUrl = await compressLocalImage(avatarUrl, 55);
      }
      saved = await market.saveProfile({
      nickname: this.data.publicProfile?this.data.nickname:'用户',
      avatarUrl,publicProfile:this.data.publicProfile,
    });
    } finally { this.setData({ saving: false }); }
    if (!saved) {
      this.setData({ saving: false });
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      return;
    }
    wx.showToast({ title: '资料已保存', icon: 'success' });
    if(this.data.phoneRequired && !this.data.phoneBound){wx.showToast({title:'买卖前还需授权手机号',icon:'none'});return;}
    this.returnToPreviousPage();
  },

  returnToPreviousPage() {
    const target = this.data.returnTo;
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    const previous = pages.length > 1 ? pages[pages.length - 2] : null;
    const previousRoute = previous && (previous.route || '').replace(/^\//, '');
    const targetRoute = target.replace(/^\//, '').split('?')[0];
    if (target && previousRoute === targetRoute) {
      wx.navigateBack({ delta: 1 });
    } else if (['pages/home/index', 'pages/bounty/index', 'pages/message/index', 'pages/my/index'].includes(targetRoute)) {
      wx.switchTab({ url: `/${targetRoute}` });
    } else if (target && target.startsWith('/pages/')) {
      wx.redirectTo({ url: target });
    } else {
      wx.switchTab({ url: '/pages/home/index' });
    }
  },
  agreementChanged(event){const field=event.currentTarget.dataset.field;if(['serviceAccepted','privacyAccepted','adultConfirmed','publicProfile','phoneConsent'].includes(field))this.setData({[field]:event.detail.value.includes('yes')});},
  openLegal(event){const kind=event.currentTarget.dataset.kind;wx.navigateTo({url:'/pages/legal/index?kind='+kind});},
  async existingOrdersLogin(){if(this.data.saving)return;this.setData({saving:true});try{await market.loginForExistingOrders();wx.navigateTo({url:'/pages/orders/index'});}catch(e){market.errorToast(e);}finally{this.setData({saving:false});}},
  browseWithoutSetup(){wx.switchTab({url:'/pages/home/index'});},
})));
