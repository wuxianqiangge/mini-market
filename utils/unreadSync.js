const { createPoller } = require('./messageSync');

function createUnreadSync({ getMarket, getRoute, setUnread, setInbox, timers }) {
  const pageOwnsPolling = () => ['pages/chat/index', 'pages/message/index'].includes(getRoute());
  return createPoller(async () => {
    if(getRoute()==='pages/message/index' && getMarket().loadInboxSummary)return null;
    if (pageOwnsPolling() && !getMarket().loadInboxSummary) return null;
    const market = getMarket();
    if (!market.isServer) return null;
    return market.loadInboxSummary?market.loadInboxSummary():market.loadConversations();
  }, page => {
    if(page && page.chatUnread!==undefined && setInbox)setInbox(page);
    else if (page && !pageOwnsPolling()) setUnread(page.unread);
  }, () => getMarket().realtimeConnected?.() ? 120000 : 30000, timers);
}

module.exports = { createUnreadSync };
