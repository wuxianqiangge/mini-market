const market = require('../../utils/market');
const { parsePoints } = require('../../utils/points');
const { assertImageSize, compressLocalImage } = require('../../utils/imageCompression');
const { isOwnListing, requireTradingProfile } = require('../../utils/marketAccess');

function saveCompressedFile(tempFilePath) {
  return new Promise((resolve, reject) => {
    wx.saveFile({
      tempFilePath,
      success: (result) => resolve(result.savedFilePath || tempFilePath),
      fail: (error) => reject(new Error((error && error.errMsg) || '压缩图片保存失败')),
    });
  });
}

Page(require('../../utils/homeSharing')('pages/release/index',require('../../utils/serverPage')({
  ...require('../../utils/merchantSubscriptions').merchantPromptHandlers,
  onHide(){this.cancelMerchantPrompt();},
  onUnload(){this.cancelMerchantPrompt();},
  data: {
    originFiles: [],
    gridConfig: { column: 4, width: 140, height: 140 },
    title: '',
    price: '',
    quickPrices: ['1', '5', '10', '20'],
    stock: 1,
    category: '怪物',
    categories: ['怪物', '其他'],
    desc: '',
    compressing: false,
    publishing: false,
    isEditing: false,
  },

  onLoad(options = {}) {
    this.releaseOptions=options;
    this.initializeForm();
  },
  onShow(){const permission=market.getMerchantPermission?.();this.setData({merchantPermission:permission?{...permission,upgradeAmountText:(Number(permission.upgradeSalesMinor)/100).toFixed(2)}:null});const profile=market.getProfile();if(this.releaseOptions && !this.formInitialized && profile?.nickname && (!profile.phoneRequired || profile.phoneBound))this.initializeForm();},
  initializeForm(){
    const options=this.releaseOptions || {};
    const returnTo = options.id ? `/pages/release/index?id=${encodeURIComponent(options.id)}` : '/pages/release/index';
    if (!requireTradingProfile(returnTo)) return;
    if (options.id) {
      const good = market.getListingById(options.id);
      if (!isOwnListing(good, market.getProfile())) {
        wx.showToast({ title: '只能编辑自己发布的藏品', icon: 'none' });
        wx.navigateBack();
        return;
      }
      this.editingId = good.id;
      this.editingRevision = good.revision;
      const imagePaths = good.images && good.images.length ? good.images : (good.image ? [good.image] : []);
      this.setData({
        title: good.name,
        price: String(good.price),
        stock: good.stock,
        category: good.category,
        desc: good.desc || '',
        originFiles: imagePaths.slice(0,1).map((url) => ({ url, tempFilePath: url, compressed: true })),
        isEditing: true,
      });
      this.formInitialized=true;
      return;
    }
    const draft = wx.getStorageSync('mini_market_draft');
    if (draft) {
      const safeDraft = { ...draft };
      delete safeDraft.condition;
      delete safeDraft.shipping;
      const category = ['怪物', '其他'].includes(safeDraft.category) ? safeDraft.category : '怪物';
      const originFiles = Array.isArray(safeDraft.originFiles) ? safeDraft.originFiles.slice(0,1) : [];
      this.setData({ ...safeDraft, category, originFiles, compressing: false, publishing: false });
      if (originFiles.length && originFiles.some((file) => !file.compressed)) {
        this.handleSuccess({ detail: { files: originFiles } });
      }
    }
    this.formInitialized=true;
  },

  async compressFiles(files) {
    const compressedFiles = [];
    for (const file of files) {
      if (file.compressed) {
        const existingPath = file.tempFilePath || file.url;
        if (market.isServer && existingPath.startsWith('https://')) { compressedFiles.push(file); continue; }
        try {
          await assertImageSize(existingPath);
          compressedFiles.push(file);
          continue;
        } catch (error) {
          if (error.code !== 'IMAGE_TOO_LARGE') throw error;
          const compressedPath = await compressLocalImage(existingPath, 40);
          const savedPath = await saveCompressedFile(compressedPath);
          compressedFiles.push({ ...file, url: savedPath, tempFilePath: savedPath, compressed: true });
          continue;
        }
      }
      const source = file.tempFilePath || file.url;
      const compressedPath = await require('../../utils/productImage')(source);
      const savedPath = await saveCompressedFile(compressedPath);
      compressedFiles.push({ ...file, url: savedPath, tempFilePath: savedPath, compressed: true });
    }
    return compressedFiles;
  },

  async handleSuccess(event) {
    const files = (event.detail && event.detail.files) || [];
    if (!files.length || this.data.compressing) return;
    if(files.length!==1){wx.showToast({title:'每个商品只能上传一张图片',icon:'none'});return;}
    this.setData({ compressing: true });
    try {
      const originFiles = await this.compressFiles(files);
      this.setData({ originFiles, compressing: false });
    } catch (error) {
      this.setData({ compressing: false });
      if(error.cancelled)return;
      wx.showModal({
        title: '图片处理失败',
        content: error.message || '请重新选择这张图片后再发布，原图尚未加入商品。',
        showCancel: false,
      });
    }
  },

  async choosePhoto(){
    if(this.data.compressing || this.data.publishing)return;
    try{
      const file=await new Promise((resolve,reject)=>wx.chooseMedia({count:1,mediaType:['image'],sourceType:['album','camera'],success:result=>resolve(result.tempFiles?.[0]),fail:reject}));
      if(file)await this.handleSuccess({detail:{files:[{url:file.tempFilePath,tempFilePath:file.tempFilePath,type:'image'}]}});
    }catch(error){if(!/cancel/i.test(error?.errMsg || ''))wx.showToast({title:'选择照片失败，请重试',icon:'none'});}
  },
  removePhoto(){if(!this.data.compressing && !this.data.publishing)this.setData({originFiles:[]});},
  previewPhoto(){const url=this.data.originFiles[0]?.url;if(url)wx.previewImage({current:url,urls:[url]});},

  handleRemove(event) {
    const { index } = event.detail;
    this.setData({ originFiles: this.data.originFiles.filter((file, fileIndex) => fileIndex !== index) });
  },

  onTitle(event) { this.setData({ title: event.detail.value }); },
  onPrice(event) { this.setData({ price: event.detail.value }); },
  onDesc(event) { this.setData({ desc: event.detail.value }); },
  chooseCategory(event) { this.setData({ category: event.currentTarget.dataset.value }); },
  choosePrice(event) { this.setData({ price: event.currentTarget.dataset.value }); },
  decreaseStock() { if (this.data.stock > 1) this.setData({ stock: this.data.stock - 1 }); },
  increaseStock() { if (this.data.stock < 99) this.setData({ stock: this.data.stock + 1 }); },

  saveDraft() {
    if (this.data.compressing) {
      wx.showToast({ title: '请等待图片处理完成', icon: 'none' });
      return;
    }
    const { title, price, stock, category, desc, originFiles } = this.data;
    wx.setStorageSync('mini_market_draft', { title, price, stock, category, desc, originFiles });
    wx.showToast({ title: '草稿已保存', icon: 'success' });
  },

  async release() {
    if (this.data.publishing) return;
    if (this.data.compressing) {
      wx.showToast({ title: '请等待图片压缩完成', icon: 'none' });
      return;
    }
    if (!requireTradingProfile('/pages/release/index')) return;
    if (this.editingId && market.getOrders().some(order=>order.goodId===this.editingId && ['PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING'].includes(order.status))) {
      wx.showModal({title:'暂不能编辑',content:'此商品有未结束订单，请先完成或关闭订单，再修改商品。',showCancel:false});return;
    }
    const { title, price, stock, category, desc, originFiles } = this.data;
    const priceMinor = parsePoints(price);
    if (!title.trim()) { wx.showToast({ title: '请填写商品名称', icon: 'none' }); return; }
    if (priceMinor === null) { wx.showToast({ title: '请输入大于 0 且最多两位小数的积分价格', icon: 'none' }); return; }
    if (!Number.isInteger(stock) || stock < 1 || stock > 99) { wx.showToast({ title: '出售数量须为 1 到 99 件', icon: 'none' }); return; }
    if (!['怪物', '其他'].includes(category)) { wx.showToast({ title: '请选择商品分类', icon: 'none' }); return; }
    if (originFiles.length!==1) { wx.showToast({ title: '每个商品须上传一张照片', icon: 'none' }); return; }
    if (originFiles.some((file) => !file.compressed)) { wx.showToast({ title: '请重新选择未压缩的图片', icon: 'none' }); return; }

    this.setData({ publishing: true });
    const publishUser=market.getProfile()?.userId;
    try {
    const images = [];
    for (const file of originFiles) images.push(market.isServer ? await market.uploadImage(file.url) : file.url);
    if (market.isServer) this.setData({ originFiles: images.map((url) => ({ url, tempFilePath: url, compressed: true })) });
    const listing = {
      id: `u${Date.now()}`,
      name: title.trim(),
      priceMinor,
      desc: desc.trim() || '欢迎联系卖家了解更多详情。',
      category,
      stock,
      images,
      tags: [category, '个人发布'],
      image: images[0],
      color: '#d3d9ca',
      createdAt: Date.now(),
      ...(market.isServer && this.editingId ? { revision: this.editingRevision } : {}),
    };
    if (this.editingId) {
      this.publishKey = this.publishKey || market.isServer && market.requestKey();
      const updated = await market.updateListing(this.editingId, listing, this.publishKey);
      if (!updated) {
        this.setData({ publishing: false });
        wx.showToast({ title: '商品不存在或无权编辑', icon: 'none' });
        return;
      }
    } else {
      this.publishKey = this.publishKey || market.isServer && market.requestKey();
      const created=await market.addListing(listing, this.publishKey);this.publishedGoodId=created?.id;
    }
    if(market.isServer&&(this.serverPageVisible===false||publishUser!==market.getProfile()?.userId))return;
    this.publishKey = null;
    wx.removeStorageSync('mini_market_draft');
    if(!this.editingId&&market.isServer){const offer=await require('../../utils/merchantSubscriptions').offerMerchantSubscription(this,market,wx,'order',this.publishedGoodId,stock);if(offer.abandoned)return;if(!offer.skipped){wx.switchTab({url:'/pages/home/index'});return;}}
    wx.showModal({ title: this.editingId ? '修改已保存' : '发布成功', content: this.editingId ? '你的藏品信息已更新。' : (market.isServer ? '商品已发布到集市。' : '商品已加入本机演示集市。'), showCancel: false, success: () => wx.switchTab({ url: '/pages/home/index' }) });
    } finally { this.setData({ publishing: false }); }
  },
})));
