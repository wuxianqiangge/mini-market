const config = require('./marketConfig');
module.exports = function serverPage(definition) {
  if (config.mode !== 'server') return definition;
  const market = require('./serverMarket');
  const initialLoad=definition.onLoad;
  definition.openRegistration=function(){wx.navigateTo({url:'/pages/profile/setup'});};
  for (const lifecycle of ['onLoad', 'onShow']) {
    const original = definition[lifecycle];
    definition[lifecycle] = async function enter(options) {
      if (lifecycle === 'onLoad') this.serverOptions = options || {};
      const entry=lifecycle==='onShow'?(this.serverPageGeneration=(this.serverPageGeneration || 0)+1):null;
      if(lifecycle==='onShow')this.serverPageVisible=true;
      const hideGeneration=this.serverPageHideGeneration||0;
      const hidden=()=>{const inactive=lifecycle==='onShow'?(!this.serverPageVisible||this.serverPageGeneration!==entry):hideGeneration!==(this.serverPageHideGeneration||0);if(inactive&&lifecycle==='onLoad'&&!this.serverPageDisposed)this.serverLoadDeferred=true;return inactive;};
      try {
        // Hide resource Moments sharing before the first asynchronous load.
        definition.enablePublicSharing?.call(this);
        const publicPage=['pages/home/index','pages/my/index','pages/search/index','pages/goods/index','pages/profile/setup','pages/profile/closed'].includes(this.route);
        if(!market.hasSession()&&!publicPage){const cleared={needsRegistration:true};for(const key of ['goods','rawGoods','orders','rawOrders','items','messages','withdrawals','chats','notices','details'])if(Array.isArray(this.data[key]))cleared[key]=[];this.setData(cleared);return;}
        if(lifecycle==='onShow')this.setData({needsRegistration:false});
        if(lifecycle==='onShow' && !this.privacyListener && typeof getApp==='function' && getApp().eventBus){this.privacyListener=()=>{const cleared={};for(const key of ['goods','results','orders'])if(Array.isArray(this.data[key]))cleared[key]=[];if('good' in this.data)cleared.good=null;this.setData(cleared);this.enablePublicSharing?.();market.refresh().then(()=>{if(!this.serverPageVisible)return;this.onShow();if(this.route==='pages/search/index' && this.data.submitted)this.search(this.data.searchValue);}).catch(market.errorToast);};getApp().eventBus.on('privacy-version-change',this.privacyListener);}
        try{await market.refresh({maxAge:5000,includeCatalog:!this.route || this.route==='pages/home/index'});}catch(error){if(this.route!=='pages/profile/setup'||error.status!==401)throw error;}
        if(hidden())return;
        const id = (this.serverOptions || {}).id;
        if (id && (this.route === 'pages/goods/index' || this.route === 'pages/release/index')) await market.loadGood(id);
        if(hidden())return;
        if(lifecycle==='onShow'&&this.serverLoadDeferred&&initialLoad){this.serverLoadDeferred=false;await initialLoad.call(this,this.serverOptions||{});if(hidden())return;}
        if (original) await original.call(this, options);
      } catch (error) { if(!hidden())market.errorToast(error); }
    };
  }
  for(const lifecycle of ['onHide','onUnload']){const original=definition[lifecycle];definition[lifecycle]=function(...args){this.serverPageHideGeneration=(this.serverPageHideGeneration||0)+1;if(lifecycle==='onUnload'){this.serverPageDisposed=true;this.serverLoadDeferred=false;}this.serverPageVisible=false;this.serverPageGeneration=(this.serverPageGeneration || 0)+1;if(this.privacyListener){getApp().eventBus.off('privacy-version-change',this.privacyListener);this.privacyListener=null;}return original?.apply(this,args);};}
  if (!definition.onPullDownRefresh) definition.onPullDownRefresh = async function reload() {
    try { await this.onShow(); } finally { wx.stopPullDownRefresh(); }
  };
  for (const [name, original] of Object.entries(definition)) {
    if (typeof original !== 'function' || ['onLoad', 'onShow'].includes(name)) continue;
    definition[name] = function safeAction(...args) {
      try { const result = original.apply(this, args); if (result && typeof result.catch === 'function') return result.catch(market.errorToast); return result; }
      catch (error) { market.errorToast(error); return undefined; }
    };
  }
  return definition;
};
