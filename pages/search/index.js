const market = require('../../utils/market');
const searchStats = require('../../utils/searchStats');
Page(require('../../utils/homeSharing')('pages/search/index',require('../../utils/serverPage')({
  async chooseSort(e){const sort=e.currentTarget.dataset.sort;if(sort===this.data.catalogSort)return;this.setData({catalogSort:sort,results:[]});if(this.data.submitted)await this.search();},
  onImageError(event){require('../../utils/imageFallback').call(this,event);},
  data: {catalogSort:'performance', ...require('../../utils/customNavigation')(), searchValue: '', historyWords: [], popularWords: [], results: [], submitted: false, isServer: Boolean(market.isServer) },
  onLoad(options) { const word = options.word ? decodeURIComponent(options.word) : ''; this.setData({ searchValue: word, historyWords: wx.getStorageSync('mini_search_history') || [], popularWords: market.isServer ? market.getPopularSearches() : searchStats.getPopularSearches(6) }); if (word) this.search(word); },
  onInput(e) { this.searchSequence=(this.searchSequence || 0)+1;this.moreResults=false;this.setData({ searchValue: e.detail.value, results: [], submitted: false }); },
  clearInput() { this.onInput({detail:{value:''}}); },
  onHide(){this.searchSequence=(this.searchSequence || 0)+1;},
  onUnload(){this.onHide();},
  goBack() { wx.navigateBack(); },
  async search(value) {
    const q = (value || this.data.searchValue).trim();
    if (!q) { this.setData({ results: [], submitted: false }); return; }
    const sequence = (this.searchSequence || 0) + 1; this.searchSequence = sequence;
    const terms = q.toLowerCase().split(/\s+/);
    const results = market.isServer ? await market.search(q,0,null,this.data.catalogSort) : market.getGoods().filter((item) => terms.every((term) => `${item.name} ${item.category} ${item.seller} ${item.desc || ''} ${item.tags.join(' ')}`.toLowerCase().includes(term)));
    if (this.searchSequence !== sequence) return;
    this.resultPage = 1;this.resultCursor=results.at(-1)?.catalogCursor || null;this.resultQuery=q; this.moreResults = results.length === (market.searchPageSize || 50);
    const history = [q, ...this.data.historyWords.filter((item) => item !== q)].slice(0, 8);
    wx.setStorageSync('mini_search_history', history);
    if (!market.isServer) searchStats.recordSearch(q);
    this.setData({ rankingAsOf:results[0]?.rankingAsOf?new Date(results[0].rankingAsOf).toLocaleString():'',searchValue: q, results, submitted: true, historyWords: history, popularWords: market.isServer ? market.getPopularSearches() : searchStats.getPopularSearches(6) });
  },
  async onReachBottom() {
    if (!market.isServer || !this.moreResults || this.loadingMore) return;
    this.loadingMore = true;
    const sequence = this.searchSequence;
    try {
      const next = await market.search(this.resultQuery, this.resultPage, this.resultCursor,this.data.catalogSort);
      if (sequence !== this.searchSequence) return;
      this.resultPage = next.catalogReset?1:this.resultPage+1;this.resultCursor=next.at(-1)?.catalogCursor || null; this.moreResults = next.length === (market.searchPageSize || 50);
      const ids = new Set(this.data.results.map((g) => g.id));
      this.setData({ results:next.catalogReset?next:[...this.data.results, ...next.filter((g) => !ids.has(g.id))] });
    } finally { this.loadingMore = false; }
  },
  handleSubmit(e) { this.search((e.detail && e.detail.value) || this.data.searchValue); },
  chooseWord(e) { const word = e.currentTarget.dataset.word; this.setData({ searchValue: word }); this.search(word); },
  clearHistory() { wx.removeStorageSync('mini_search_history'); this.setData({ historyWords: [] }); },
  openGood(e) { wx.navigateTo({ url: `/pages/goods/index?id=${e.currentTarget.dataset.id}` }); },
  publishCommission(){wx.navigateTo({url:'/pages/commissions/publish?type=monster&title='+encodeURIComponent(this.resultQuery||this.data.searchValue)});},
})));
