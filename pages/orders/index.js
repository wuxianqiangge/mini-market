const market = require('../../utils/market');
const choosePayment=require('../../utils/paymentChoice');
const paymentResult=require('../../utils/paymentResult');
const labels={'PENDING_PAYMENT':'待支付',WAITING_DELIVERY:'待发货',DELIVERED:'卖家已交付',COMPLETED:'交易完成',CANCELLED:'订单取消',REFUNDING:'退款处理中',REFUNDED:'退款完成',DISPUTED:'交易纠纷'};
function formatOrderTime(value){
  const d=new Date(Number(value)+8*3600000);if(!Number.isFinite(d.getTime()))return '时间待同步';
  const pad=n=>String(n).padStart(2,'0');return d.getUTCFullYear()+'年'+pad(d.getUTCMonth()+1)+'月'+pad(d.getUTCDate())+'日 '+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes());
}
function orderDisplay(order,now) {
  const pending=order.status==='DISPUTED' && order.refundStage==='pending_seller';
  const deadline=order.status==='PENDING_PAYMENT'?order.paymentExpiresAt:order.status==='DELIVERED'?order.receiptDueAt:pending?order.refundResponseDueAt:null;
  const left=deadline?Math.max(0,Math.ceil((deadline-now)/1000)):0;
  const duration=Math.floor(left/3600)+'小时'+Math.floor(left%3600/60)+'分'+left%60+'秒';
  return {...order,statusText:pending?'等待卖家处理退款':order.status==='DISPUTED'?'平台介入中':labels[order.status] || order.status,
    countdown:order.riskHold?'交易风险审核中，结算暂停':pending?(!deadline?'等待卖家处理，未启用自动超时；需要帮助可联系平台':left?'卖家处理剩余 '+duration+'；超时转平台审核，订单继续冻结':'卖家处理已超时，等待平台审核；不会自动退款'):order.disputeStatus==='open'?'平台正在处理，该订单已冻结':order.status==='PENDING_PAYMENT'?(!deadline?'未启用支付超时，请及时付款或取消；微信支付仍受渠道有效期限制':left?'支付剩余 '+duration:'支付超时，正在核对付款状态'):order.status==='DELIVERED'?(!deadline?'未启用自动收货，收到物品后请买家确认收货':'无有效纠纷时，'+(left?duration+'后':'即将')+'自动确认收货'):'',
    canRequestRefund:order.status==='WAITING_DELIVERY' && order.disputeStatus!=='open',
    canRespondRefund:pending,
    refundHint:order.status==='WAITING_DELIVERY' && order.refundEligibleAt && now<order.refundEligibleAt?'可申请未发货退款时间：'+formatOrderTime(order.refundEligibleAt)+'（北京时间）':'',
    refundProgress:order.status==='REFUNDING'?'退款处理中，确认成功后按原支付来源退回':order.status==='REFUNDED'?(order.paymentChannel==='WECHAT'?'微信原路退款已确认，到账时间以支付渠道为准':'退款已按原支付来源退回'):'',
    canComplain:['WAITING_DELIVERY','DELIVERED'].includes(order.status) && order.disputeStatus!=='open',
    canDelete:['COMPLETED','CANCELLED','REFUNDED'].includes(order.status)};
}
Page(require('../../utils/homeSharing')('pages/orders/index',require('../../utils/serverPage')({
  ...require('../../utils/buyerSubscriptions').paymentSubscriptionHandlers,
  async subscribeReminders(e){
    if(this.subscriptionBusy)return;const order=this.data.rawOrders.find(o=>o.id===e.currentTarget.dataset.id);
    const buyerId=market.getProfile()?.userId,generation=this.subscriptionGeneration || 0;
    const isCurrent=()=>!this.paymentSubscriptionHidden && generation===(this.subscriptionGeneration || 0) && buyerId===market.getProfile()?.userId && this.data.role==='buyer';
    if(!order || !buyerId || !isCurrent())return;this.subscriptionBusy=true;
    try{const result=await require('../../utils/buyerSubscriptions').subscribeBuyerOrder(market,wx,order.id,order.status,isCurrent);
      if(!isCurrent() || result.stale)return;
      wx.showToast({title:result.unavailable?'微信提醒暂不可用':result.accepted?'订阅已提交，以微信发送结果为准':'未订阅，不影响交易',icon:'none'});
    }catch(error){if(isCurrent())market.errorToast(error);}finally{if(generation===(this.subscriptionGeneration || 0))this.subscriptionBusy=false;}
  },
  onImageError(event){require('../../utils/imageFallback').call(this,event);},
  data: { orders: [], rawOrders: [], balance: 0, role: 'buyer', filter: 'all',supportWechat:'xxxxxxxxx',isServer:Boolean(market.isServer),alerts:[], filters: [{ key: 'all', label: '全部' },{key:'PENDING_PAYMENT',label:'待支付'}, { key: 'WAITING_DELIVERY', label: '待发货' }, { key: 'DELIVERED', label: '已交付' },{key:'DISPUTED',label:'售后中'}, { key: 'COMPLETED', label: '已完成' },{key:'CANCELLED',label:'已取消'},{key:'REFUNDING',label:'退款中'},{key:'REFUNDED',label:'已退款'}] },
  onLoad(options={}) {this.focusOrderId=/^[a-f0-9-]{36}$/i.test(options.orderId || '')?options.orderId:'';this.setData({role:options.role==='seller'?'seller':'buyer',filter:this.data.filters.some(f=>f.key===options.status)?options.status:'all'});},
  onShow() {
    this.paymentSubscriptionHidden=false;
    this.stopCountdown();this.countdownTimer=setInterval(()=>this.updateCountdown(),1000);
    if(!market.isServer)return this.refresh();
    if(!this.orderPoller)this.orderPoller=require('../../utils/messageSync').createPoller(()=>this.refresh(true,true),()=>{},()=>market.realtimeConnected?.()?120000:30000,undefined,market.errorToast);
    this.orderPoller.start();
    require('../../utils/realtimePage').watchRealtime(this,event=>{if(['orders','all','resync'].includes(event.kind))this.orderPoller.wake();});
  },
  onHide() {this.reviewGeneration=(this.reviewGeneration||0)+1;this.setData({reviewOpen:false}); this.subscriptionGeneration=(this.subscriptionGeneration || 0)+1;this.subscriptionBusy=false;this.cancelPaymentSubscription();this.orderSequence=(this.orderSequence || 0)+1;this.orderPoller?.stop();this.stopRealtimeWatch?.();this.stopCountdown(); },
  onUnload() { this.onHide(); },
  stopCountdown() { if (this.countdownTimer) clearInterval(this.countdownTimer); this.countdownTimer=null; },
  updateCountdown() {
    if (!market.isServer) { const profile=market.getProfile();this.data.rawOrders=market.getUserOrders(profile && profile.userId,this.data.role); }
    const now=market.getServerNow ? market.getServerNow() : Date.now();
    const filter=this.data.filter;
    const orders=this.data.rawOrders.filter(order=>(this.data.role!=='seller'||order.status!=='CANCELLED')).filter(order=>filter==='all'?order.status!=='CANCELLED':order.status===filter || filter==='DISPUTED' && order.disputeStatus==='open');
    this.setData({orders:orders.map(order=>orderDisplay(order,now))});
  },
  async refresh(reset = true, preserveRange = false) {
    const profile = market.getProfile();
    const role = this.data.role; const filter = this.data.filter;
    const sequence = (this.orderSequence || 0) + 1; this.orderSequence = sequence;
    let rawOrders;
    const initialFocus=!!this.focusOrderId&&!this.orderContext;
    if(market.isServer&&this.focusOrderId){
      if(preserveRange&&this.orderContext){rawOrders=await market.refreshOrderContext(this.data.rawOrders,role,filter);}
      else{const context=await market.loadOrderContext(this.focusOrderId,role);if(sequence!==this.orderSequence)return;this.orderContext=context;rawOrders=context.items;this.setData({role:context.role,filter:context.status,focusId:this.focusOrderId,contextNewer:!!context.previousCursor});}
    }else rawOrders=market.isServer?await market.loadMyOrders(role,filter,reset,preserveRange?this.data.rawOrders.length:0):market.getUserOrders(profile&&profile.userId,role);
    if (sequence !== this.orderSequence || !this.focusOrderId&&(role !== this.data.role || filter !== this.data.filter)) return;
    this.setData({ rawOrders,supportWechat:market.getSupportWechat(),balance:market.getBalance(),alerts:market.getNotifications ? market.getNotifications().slice(0,5) : [] });
    this.updateCountdown();
    if(this.focusOrderId&&(!preserveRange||initialFocus)){const id=this.focusOrderId;this.setData({focusId:id},()=>{if(id===this.focusOrderId)wx.pageScrollTo?.({selector:'#order-'+id,duration:250,offsetTop:-12});});}
  },
  async loadContextPage(direction){
    if(this.data.rawOrders.length>=200){wx.showToast({title:'请切换筛选查看更早订单',icon:'none'});return;}
    if(this.loadingMore||!this.orderContext)return;const cursor=direction==='newer'?this.orderContext.previousCursor:this.orderContext.nextCursor;if(!cursor)return;
    const sequence=this.orderSequence,user=market.getProfile()?.userId;this.loadingMore=true;
    try{const page=await market.loadOrderContextPage(this.data.role,this.data.filter,cursor,direction);if(sequence!==this.orderSequence||user!==market.getProfile()?.userId)return;const ids=new Set(this.data.rawOrders.map(o=>o.id)),extra=page.items.filter(o=>!ids.has(o.id));if(direction==='newer'){this.orderContext.previousCursor=page.previousCursor;this.setData({rawOrders:[...extra,...this.data.rawOrders],contextNewer:!!page.previousCursor});}else{this.orderContext.nextCursor=page.nextCursor;this.setData({rawOrders:[...this.data.rawOrders,...extra]});}this.updateCountdown();}finally{this.loadingMore=false;}
  },
  loadNewerOrders(){return this.loadContextPage('newer');},
  async onReachBottom() {
    if (!market.isServer || this.loadingMore) return;
    if(this.focusOrderId)return this.loadContextPage('older');
    this.loadingMore = true;
    try { await this.refresh(false); } finally { this.loadingMore = false; }
  },
  chooseRole(e) { this.focusOrderId='';this.orderContext=null;this.setData({focusId:'',contextNewer:false, role: e.currentTarget.dataset.value, filter: 'all' }); this.refresh(); },
  deleteOrder(event) {
    const id = event.currentTarget.dataset.id;
    wx.showModal({ title: '删除订单？', content: '订单将从你的列表中移除，交易记录和积分流水仍会保留。', confirmText: '删除订单', success: async (result) => {
      if (!result.confirm) return;
      try {
      const profile = market.getProfile();
      const deleted = profile && await market.deleteOrder(id, profile.userId);
      if(deleted&&id===this.focusOrderId){this.focusOrderId='';this.orderContext=null;this.setData({focusId:'',contextNewer:false});}
      wx.showToast({ title: deleted ? '订单已删除' : '只能删除自己的已关闭订单', icon: deleted ? 'success' : 'none' });
      this.refresh();
      } catch (error) { market.errorToast(error); }
    } });
  },
  chooseFilter(e) { this.focusOrderId='';this.orderContext=null;this.setData({focusId:'',contextNewer:false, filter: e.currentTarget.dataset.value, orders: [] }); return this.refresh(); },
  async payOrder(e) {
    if(!require('../../utils/marketAccess').requireTradingProfile('/pages/orders/index'))return;
    if(this.paying) return;this.paying=true;
    try {const order=this.data.rawOrders.find(item=>item.id===e.currentTarget.dataset.id);if(!order) return;
      const buyerId=market.getProfile()?.userId;const choice=await choosePayment(order);if(!choice) return;
      const response=await market.payOrder(order.id,choice);wx.showToast({title:paymentResult(response),icon:response.ok?'success':'none'});const subscription=await require('../../utils/buyerSubscriptions').offerBuyerPaymentSubscription(market,wx,order.id,response,buyerId,this);if(!subscription.abandoned && !this.paymentSubscriptionHidden)await this.refresh();
    } catch(error){market.errorToast(error);}finally{this.paying=false;}
  },
  cancelOrder(e) {
    wx.showModal({title:'取消待支付订单？',content:'服务器核对支付渠道并确认未支付后，才能关闭订单和释放库存。',success:async choice=>{
      if (!choice.confirm) return;
      try { const closed=await market.cancelOrder(e.currentTarget.dataset.id);if(closed===false)wx.showToast({title:'订单已付款，未取消，请刷新查看',icon:'none'});await this.refresh(); } catch(error) { market.errorToast(error); }
    }});
  },
  openDispute(e) {
    const {id}=e.currentTarget.dataset;const kind=e.currentTarget.dataset.kind==='refund'?'refund':'complaint';
    const order=this.data.rawOrders.find(o=>o.id===id),now=market.getServerNow?market.getServerNow():Date.now();
    if(kind==='refund' && order?.status==='WAITING_DELIVERY' && order.refundEligibleAt && now<order.refundEligibleAt){wx.showModal({title:'尚未到申请时间',content:'可于 '+formatOrderTime(order.refundEligibleAt)+'（北京时间）申请未发货退款。如遇诈骗等异常，可使用投诉入口。',showCancel:false});return;}
    wx.showModal({title:kind==='refund'?'未发货申请退款':'提交投诉',editable:true,placeholderText:kind==='refund'?'请填写退款原因':'请说明遇到的问题',content:kind==='refund'?'申请提交后等待卖家处理；该订单暂停发货和结算。卖家拒绝或处理超时后转平台审核。':'提交后冻结此订单，暂停自动确认与结算，由平台核查。',success:async choice=>{
      if (!choice.confirm || !(choice.content || '').trim()) return;
      try { await market.requestOrderDispute(id,kind,choice.content.trim(),order?.disputeRevision);
        this.setData({rawOrders:this.data.rawOrders.map(order=>order.id===id?{...order,status:'DISPUTED',disputeStatus:'open',refundStage:kind==='refund'?'pending_seller':'platform_review',disputeReason:choice.content.trim()}:order)});
        this.updateCountdown();wx.showModal({title:kind==='refund'?'退款申请已提交':'投诉已提交，订单已冻结',content:kind==='refund'?'请等待卖家处理，可在此订单查看进度；拒绝或超时后平台将介入。':'管理员微信：'+this.data.supportWechat+'。请提供订单号 '+(this.data.rawOrders.find(o=>o.id===id)?.orderCode || id)+'，由管理员核查处理。'+(this.data.supportWechat==='xxxxxxxxx'?'该微信号暂为占位号，等待平台配置。':''),showCancel:false});try{await this.refresh();}catch(error){market.errorToast(error);} } catch(error) { market.errorToast(error); }
    }});
  },
  respondRefund(e){
    if(this.refundDecisionBusy)return;this.refundDecisionBusy=true;
    const {id,action}=e.currentTarget.dataset,isReject=action==='reject';
    wx.showModal({title:isReject?'拒绝退款并转平台？':'同意原路退款？',content:isReject?'必须填写拒绝理由，订单将转平台审核并继续冻结。':'同意后进入退款处理，付款将按原来源退回，此决定不可撤销。',editable:isReject,placeholderText:'填写拒绝理由',success:async choice=>{
      try{if(!choice.confirm)return;if(isReject && !(choice.content || '').trim()){wx.showToast({title:'请填写拒绝理由',icon:'none'});return;}
      const result=await market.respondRefund(id,{action,...(isReject?{reason:choice.content.trim()}:{})});
      wx.showToast({title:result.ok?(isReject?'已转平台审核':'已同意，退款处理中'):'已超时，转平台审核',icon:'none'});await this.refresh();
      }catch(error){market.errorToast(error);}finally{this.refundDecisionBusy=false;}
    },fail:()=>{this.refundDecisionBusy=false;}});
  },
  advance(e) {
    const { id, status } = e.currentTarget.dataset;
    if (status === 'WAITING_DELIVERY' && this.data.role === 'seller') {
      wx.showModal({title:'确认已发货？',content:'请确认已经在游戏内交付商品。确认后开始收货计时，无需填写交付记录。',success:async res=>{if(!res.confirm)return;try{const profile=market.getProfile();const result=await market.shipOrder(id,profile && profile.userId);if(!result)throw new Error('订单已变化或无交付权限');await this.refresh();wx.showToast({title:'已确认交付',icon:'success'});}catch(error){market.errorToast(error);}}});
    } else if (status === 'DELIVERED' && this.data.role === 'buyer') {
      wx.showModal({ title: '确认已收到商品？', confirmText:'已收到',cancelText:'尚未收到',content: market.isServer ? '请确认商品已实际收到，并已核对无误。未收到商品请勿提前确认；确认后交易将完成，可能影响后续争议处理。遇到问题请先联系卖家或提交投诉。' : '确认后更新本机演示订单状态。', success: async (res) => {
        if (!res.confirm) return;
        try { const profile = market.getProfile(); const settled = await market.confirmReceipt(id, profile && profile.userId); wx.showToast({ title: settled ? '收货已确认' : '订单状态或积分异常', icon: settled ? 'success' : 'none' });await this.refresh();if(settled&&market.isServer&&!this.paymentSubscriptionHidden&&!this.data.paymentSubscriptionPrompt&&!this.reviewInvited?.has(id)){this.reviewInvited ||= new Set();this.reviewInvited.add(id);await this.openReview({currentTarget:{dataset:{id}}});} }
        catch (error) { market.errorToast(error); }
      } });
    }
  },
  async openReview(e){
   if(!market.isServer||this.data.role!=='buyer')return;
   const generation=(this.reviewGeneration||0)+1;this.reviewGeneration=generation;const buyerId=market.getProfile()?.userId,id=e.currentTarget.dataset.id;
   try{const result=await market.reviewEligibility(id);if(this.paymentSubscriptionHidden||generation!==this.reviewGeneration||buyerId!==market.getProfile()?.userId)return;
    if(!result.canReview){wx.showModal({title:result.existingReview?'已评价':'暂不能评价',content:result.existingReview?result.existingReview.score+'分 · '+(result.existingReview.text||'未填写文字'):result.reason,showCancel:false});return;}
    this.reviewOrder=id;this.reviewBuyer=buyerId;this.reviewKey=market.requestKey();this.setData({reviewOpen:true,reviewScore:null,reviewText:'',reviewLength:0,reviewScores:[0,1,2,3,4,5],reviewSubmitting:false});
   }catch(error){if(generation===this.reviewGeneration)market.errorToast(error);}
  },
  closeReview(){this.reviewGeneration=(this.reviewGeneration||0)+1;this.setData({reviewOpen:false});},
  chooseReviewScore(e){if(!this.data.reviewSubmitting)this.setData({reviewScore:Number(e.currentTarget.dataset.score)});},
  editReview(e){if(this.data.reviewSubmitting)return;const text=e.detail.value;this.setData({reviewText:text,reviewLength:require('../../utils/reviewText').reviewTextLength(text)});},
  async sendReview(){
   if(this.data.reviewSubmitting)return;if(this.data.reviewScore===null){wx.showToast({title:'请选择0至5分',icon:'none'});return;}
   if(this.data.reviewLength>50){wx.showToast({title:'文字最多50个字符',icon:'none'});return;}
   const generation=this.reviewGeneration;if(this.reviewBuyer!==market.getProfile()?.userId)return this.closeReview();this.setData({reviewSubmitting:true});
   try{await market.submitReview(this.reviewOrder,{score:this.data.reviewScore,text:this.data.reviewText.trim()},this.reviewKey);if(generation!==this.reviewGeneration||this.reviewBuyer!==market.getProfile()?.userId)return;this.closeReview();wx.showToast({title:'匿名评价已提交',icon:'success'});}
   catch(error){if(generation===this.reviewGeneration)market.errorToast(error);}
   finally{if(generation===this.reviewGeneration)this.setData({reviewSubmitting:false});}
  },
  contactAdmin(){wx.setClipboardData({data:this.data.supportWechat,success:()=>wx.showModal({title:'联系管理员',content:'微信号：'+this.data.supportWechat+'。请提供订单号；先提交投诉才能暂停自动确认与结算。',showCancel:false})});},
  contactCounterparty(e) { const order=this.data.rawOrders.find(item=>item.id===e.currentTarget.dataset.id);if(!order || order.counterpartyClosed)return;const id=this.data.role==='seller'?order.buyerId:order.sellerId;const name=order.counterpartyName || (this.data.role==='seller'?order.buyerName:order.seller) || '藏家';if(id)wx.navigateTo({ url: `/pages/chat/index?userId=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}` }); },
  goExplore() { wx.switchTab({ url: '/pages/home/index' }); },
})));
