const market = require('../../utils/market');
const { parsePoints, formatPoints, calculateWithdrawalFee } = require('../../utils/points');
const {authorizePayout}=require('../../utils/payoutAuthorization');

function walletView() {
  const wallet = market.getWallet();
  const policy=market.getWithdrawalPolicy();
  const minimumMinor=Math.max(1,policy.minimum);
  const withdrawalLimits=[policy.maximum?'单次最多 '+formatPoints(policy.maximum)+' 分':'单次金额不限',policy.dailyCount?'每日最多 '+policy.dailyCount+' 次':'每日次数不限',policy.dailyMaximum?'每日合计最多 '+formatPoints(policy.dailyMaximum)+' 分':'每日金额不限'].join('，');
  return {
    wechatPayment:Boolean(market.getPaymentCapabilities?.().wechat),feeBps:policy.feeBps ?? 1500,feePercent:(policy.feeBps ?? 1500)/100,
    legacyMinor:wallet.spendablePoints,spendable: formatPoints(wallet.spendablePoints),
    frozen: formatPoints(wallet.frozenPoints),
    withdrawable: formatPoints(wallet.withdrawablePoints),
    trading:formatPoints(wallet.tradingPoints ?? wallet.withdrawablePoints),cooling:formatPoints(wallet.coolingPoints || 0),coolingMinor:wallet.coolingPoints || 0,
    total: formatPoints(wallet.totalPoints-wallet.spendablePoints),
    minimumMinor,minimum:formatPoints(minimumMinor),maximum:formatPoints(policy.maximum),dailyMaximum:formatPoints(policy.dailyMaximum),dailyCount:policy.dailyCount,withdrawalLimits,
    withdrawableMinor: wallet.withdrawablePoints,
  };
}

Page(require('../../utils/homeSharing')('pages/points/index',require('../../utils/serverPage')({
  ...require('../../utils/merchantSubscriptions').merchantPromptHandlers,
  data: {
    ...walletView(),
    isServer: Boolean(market.isServer),
    withdrawalAmount: '',
    withdrawFee: '0',
    withdrawNet: '0',
    withdrawing: false,
    requests: [],
    payoutEnabled:false,payoutStatus:'disabled',authorizing:false,
  },

  onShow() {
    this.payoutVisible=true;
    this.setData({withdrawing:false});
    return this.refreshWallet();
  },
  onHide(){this.cancelMerchantPrompt();this.payoutVisible=false;this.payoutGeneration=(this.payoutGeneration||0)+1;},
  onUnload(){this.onHide();},
  async refreshPayoutAuthorization(){
    if(!market.isServer||!market.getPayoutAuthorization)return;
    const user=market.getProfile()?.userId,generation=this.payoutGeneration||0;
    const state=await (this.awaitingPayout?market.syncPayoutAuthorization():market.getPayoutAuthorization());
    if(this.payoutVisible&&user===market.getProfile()?.userId&&generation===(this.payoutGeneration||0))this.setData({payoutEnabled:!!state.enabled,payoutStatus:state.status});
    if(state.status==='TAKING_EFFECT')this.awaitingPayout=false;
  },
  async authorizePayout(){
    if(this.data.authorizing)return;const user=market.getProfile()?.userId,generation=this.payoutGeneration||0;
    const alive=()=>this.payoutVisible&&user===market.getProfile()?.userId&&generation===(this.payoutGeneration||0);
    this.setData({authorizing:true});this.awaitingPayout=true;
    try{const state=await authorizePayout({api:market,wx,alive});if(state&&alive())this.setData({payoutEnabled:!!state.enabled,payoutStatus:state.status});}
    catch(error){if(alive())market.errorToast(error);}finally{this.setData({authorizing:false});}
  },

  async refreshWallet() {
    const requests = market.isServer ? await market.loadWithdrawals(true) : market.getWithdrawals();
    this.setData({ ...walletView(), requests,merchantNoticeEnabled:!!market.getMerchantSubscriptionConfig?.()?.enabled });
    this.onWithdrawalAmount({detail:{value:this.data.withdrawalAmount}});
    try{await this.refreshPayoutAuthorization();}catch(error){market.errorToast(error);}
  },
  async enableWithdrawalNotice(event){
    if(this.data.merchantNoticeBusy)return;const id=event.currentTarget.dataset.id,user=market.getProfile()?.userId,generation=this.payoutGeneration||0;
    const alive=()=>this.payoutVisible&&user===market.getProfile()?.userId&&generation===(this.payoutGeneration||0);
    const work=require('../../utils/merchantSubscriptions').subscribeMerchant(market,wx,'withdrawal',id,alive);this.setData({merchantNoticeBusy:true});
    try{const r=await work;if(alive())wx.showToast({title:r.accepted?'提醒授权已记录':'未开启提醒',icon:'none'});}catch(e){if(alive())market.errorToast(e);}finally{this.setData({merchantNoticeBusy:false});}
  },
  async onReachBottom() {
    if (!market.isServer || this.loadingMore) return;
    this.loadingMore = true;
    try { this.setData({ requests: await market.loadWithdrawals(false) }); } finally { this.loadingMore = false; }
  },

  onWithdrawalAmount(event) {
    const withdrawalAmount = (event.detail && event.detail.value) || '';
    const amountMinor = parsePoints(withdrawalAmount);
    const fee = amountMinor === null ? 0 : calculateWithdrawalFee(amountMinor,this.data.feeBps);
    this.setData({
      withdrawalAmount,
      withdrawFee: formatPoints(fee),
      withdrawNet: formatPoints(amountMinor === null ? 0 : amountMinor - fee),
    });
  },

  submitWithdrawal() {
    if (this.data.withdrawing) return;
    const withdrawalUser=market.getProfile?.()?.userId,withdrawalGeneration=this.payoutGeneration||0;
    const sameWithdrawalContext=()=>this.payoutVisible&&!!withdrawalUser&&withdrawalUser===market.getProfile()?.userId&&withdrawalGeneration===(this.payoutGeneration||0);
    if(this.data.payoutEnabled&&this.data.payoutStatus!=='TAKING_EFFECT'){wx.showToast({title:'请先开通微信收款',icon:'none'});return;}
    const amountMinor = parsePoints(this.data.withdrawalAmount);
    if (amountMinor === null || amountMinor < this.data.minimumMinor) {
      wx.showToast({ title: `提现申请至少 ${this.data.minimum} 分，最多两位小数`, icon: 'none' });
      return;
    }
    const wallet = market.getWallet();
    if (amountMinor > wallet.withdrawablePoints) {
      wx.showToast({ title: '可提现积分不足', icon: 'none' });
      return;
    }
    const expectedFeeBps=this.data.feeBps;
    const feeMinor = calculateWithdrawalFee(amountMinor,expectedFeeBps);
    const netMinor = amountMinor - feeMinor;
    if(this.data.payoutEnabled&&netMinor<10){wx.showToast({title:'微信到账金额最低0.10元，请增加申请金额',icon:'none'});return;}
    if (netMinor < 1) {
      wx.showToast({ title: '扣除手续费后到账须至少0.01元，请增加申请金额', icon: 'none' });
      return;
    }
    this.setData({ withdrawing: true });
    wx.showModal({
      title: '确认提现申请',
      content: `申请 ${formatPoints(amountMinor)} 分，手续费 ${expectedFeeBps/100}%（${formatPoints(feeMinor)} 分），预计到账 ${formatPoints(netMinor)} 元。${market.isServer ? '提交后冻结申请积分，审核通过后转账。' : '当前是本机演示，不会发送到真实后台。'}`,
      confirmText: '确认申请',
      success: async (result) => {
        if (!result.confirm) {
          if(!market.isServer||sameWithdrawalContext())this.setData({ withdrawing: false });
          return;
        }
        if(market.isServer&&!sameWithdrawalContext())return;
        if (this.requestAmount !== amountMinor) this.withdrawKey = null;
        this.requestAmount = amountMinor;
        const keyStorage = market.isServer ? `mini_server_withdrawal_${withdrawalUser}_${amountMinor}` : '';
        this.withdrawKey = this.withdrawKey || (keyStorage && wx.getStorageSync(keyStorage)) || `W${Date.now()}${Math.floor(Math.random() * 1000000)}`;
        if (keyStorage) wx.setStorageSync(keyStorage, this.withdrawKey);
        let response;
        try { if(this.data.payoutEnabled)await market.syncPayoutAuthorization();if(market.isServer&&!sameWithdrawalContext())return;response = await market.requestWithdrawal(amountMinor, this.withdrawKey,expectedFeeBps); }
        catch (error) {
          if(market.isServer&&!sameWithdrawalContext())return;
          if(error.status===409&&['WITHDRAWAL_SOURCE_LIMIT','WITHDRAWAL_SOURCE_COMPLEXITY','WITHDRAWAL_SOURCE_INVALID'].includes(error.code)){
            const hint=error.code==='WITHDRAWAL_SOURCE_LIMIT'?error.maxAmountMinor:undefined;
            const canFill=()=>{
              if(!sameWithdrawalContext()||parsePoints(this.data.withdrawalAmount)!==amountMinor||!Number.isSafeInteger(hint)||hint<=0||hint>=amountMinor)return false;
              const policy=market.getWithdrawalPolicy(),wallet=market.getWallet(),feeBps=policy.feeBps??this.data.feeBps;
              const minimum=policy.minimum??this.data.minimumMinor;
              if(!Number.isSafeInteger(minimum)||minimum<0||!Number.isSafeInteger(feeBps)||feeBps<0||feeBps>5000)return false;
              if(!Number.isSafeInteger(wallet.withdrawablePoints)||hint<Math.max(1,minimum)||hint>wallet.withdrawablePoints)return false;
              for(const maximum of [policy.maximum,policy.dailyMaximum])if(maximum!=null&&(!Number.isSafeInteger(maximum)||maximum<0||maximum>0&&hint>maximum))return false;
              const net=hint-calculateWithdrawalFee(hint,feeBps);
              return net>=(this.data.payoutEnabled?10:1)&&(!this.data.payoutEnabled||this.data.payoutStatus==='TAKING_EFFECT');
            };
            const offered=canFill();
            wx.showModal({title:'提现申请未提交',content:(error.code==='WITHDRAWAL_SOURCE_LIMIT'?'本次申请未提交，未冻结积分。\n':'')+(error.message||'请联系平台核查收益来源。')+(offered?`\n可填入 ${formatPoints(hint)} 分，重新核对手续费后再次确认申请。`:''),showCancel:offered,confirmText:offered?'填入金额':'知道了',success:choice=>{
              if(!choice.confirm||!offered||!canFill())return;
              this.withdrawKey=null;this.requestAmount=null;
              this.setData({...walletView()});this.onWithdrawalAmount({detail:{value:formatPoints(hint)}});
            }});
            return;
          }
          market.errorToast(error);return;
        }
        finally { if(!market.isServer||sameWithdrawalContext())this.setData({ withdrawing: false }); }
        if(market.isServer&&!sameWithdrawalContext())return;
        if (!response.ok) {
          const message = response.reason === 'insufficient' ? '可提现积分不足' : '提现申请没有成功，请刷新后重试';
          wx.showToast({ title: message, icon: 'none' });
          return;
        }
        if(market.isServer&&(!this.payoutVisible||withdrawalUser!==market.getProfile()?.userId||withdrawalGeneration!==(this.payoutGeneration||0)))return;
        if (keyStorage) wx.removeStorageSync(keyStorage);
        this.withdrawKey = null;
        this.setData({ withdrawalAmount: '' });
        this.refreshWallet();
        wx.showToast({ title: market.isServer ? '提现申请已提交' : '演示申请已记录', icon: 'success' });
        if(market.isServer&&response.request?.id&&this.payoutVisible)await require('../../utils/merchantSubscriptions').offerMerchantSubscription(this,market,wx,'withdrawal',response.request.id);
      },
      fail: () => {if(!market.isServer||sameWithdrawalContext())this.setData({ withdrawing: false });},
    });
  },

  openLedger(){wx.navigateTo({url:'/pages/points/ledger'});},
  showRules() {
    wx.showModal({
      title: '积分与提现说明',
      content: `1积分按1元计价。交易收益冷静期内不可使用；到期且无风险后可用于购买或申请提现。冻结积分暂不可用。提现手续费 ${this.data.feePercent}%，最低 ${this.data.minimum} 积分。每笔来源和变化可在积分明细查看。`,
      showCancel: false,
    });
  },
})));
