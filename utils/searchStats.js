const storageKey = 'mini_search_counts';
const POPULAR_SEARCH_SCOPE = 'local';

function readCounts() {
  const counts = wx.getStorageSync(storageKey);
  return counts && typeof counts === 'object' && !Array.isArray(counts) ? counts : {};
}

function recordSearch(value) {
  const term = String(value || '').trim();
  if (!term) return;
  const key = term.toLowerCase();
  const counts = readCounts();
  const previous = counts[key];
  counts[key] = {
    term: previous && previous.term ? previous.term : term,
    count: Number.isSafeInteger(previous && previous.count) ? previous.count + 1 : 1,
  };
  wx.setStorageSync(storageKey, counts);
}

function getPopularSearches(limit = 6) {
  return Object.values(readCounts())
    .filter((entry) => entry && typeof entry.term === 'string' && Number.isSafeInteger(entry.count) && entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, Math.min(6, Math.max(0, limit)))
    .map((entry) => entry.term);
}

module.exports = { POPULAR_SEARCH_SCOPE, getPopularSearches, recordSearch };
