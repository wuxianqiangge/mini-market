import {orderNotificationText} from './orderNotificationText.js';
import { inboxSummary } from './inbox.js';
import {wechatCollectionEnabled} from './wechatPay.js';
import { loadImageViews } from './imageViews.js';
import { transaction } from './db.js';
import { profileView, goodView, orderView, withdrawalView, time } from './catalog.js';
import { controls } from './controls.js';
import { balances } from './settlements.js';
import {paymentHolds} from './money.js';
import { rules } from './rules.js';
import {buyerSubscriptionConfig} from './siteSettings.js';
import {merchantSubscriptionConfig} from './merchantReminders.js';
import {quotaSummary} from './merchantQuota.js';
import {cachedPopularSearches} from './popularSearches.js';
import {goodsVisibility} from './goodsVisibility.js';
export async function snapshot(user, {light=false}={}) {
  const goodsHidden=await goodsVisibility.hidden();
  const [buyerSubscription,popularWords,merchantSubscription]=await Promise.all([buyerSubscriptionConfig(),goodsHidden?[]:cachedPopularSearches(),merchantSubscriptionConfig()]);
  return transaction(async (pool) => {
  const result = await Promise.all([
    pool.query('SELECT * FROM users WHERE id=$1', [user.id]),
    pool.query('SELECT * FROM wallets WHERE user_id=$1', [user.id]),
    light||goodsHidden?Promise.resolve({rows:[]}):pool.query('SELECT g.*,u.nickname,u.avatar FROM goods g JOIN users u ON u.id=g.seller_id WHERE g.seller_id=$1 AND g.owner_hidden_at IS NULL ORDER BY g.created_at DESC LIMIT 200', [user.id]),
    light?Promise.resolve({rows:[]}):pool.query('SELECT o.*,(SELECT closed_at FROM users WHERE id=o.buyer_id) buyer_closed_at,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at FROM orders o WHERE (buyer_id=$1 OR seller_id=$1) AND (o.status<>\'CANCELLED\' OR o.buyer_id=$1) AND NOT EXISTS(SELECT 1 FROM order_hidden h WHERE h.order_id=o.id AND h.user_id=$1) ORDER BY created_at DESC LIMIT 200', [user.id]),
    light?Promise.resolve({rows:[]}):pool.query('SELECT * FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100', [user.id]),
    Promise.resolve({rows:[]}), // Dedicated chat endpoints load messages incrementally.

    Promise.resolve({rows:popularWords.map(term=>({term}))}),
    pool.query(`SELECT
      ${goodsHidden?'0':"(SELECT count(*) FROM goods WHERE seller_id=$1 AND owner_hidden_at IS NULL)"} listings,
      ${goodsHidden?'0':"(SELECT count(*) FROM goods WHERE seller_id=$1 AND owner_hidden_at IS NULL AND status='on-sale')"} selling,
      ${goodsHidden?'0':"(SELECT count(*) FROM goods WHERE seller_id=$1 AND owner_hidden_at IS NULL AND status='off-shelf')"} unlisted,
      (SELECT count(*) FROM orders o WHERE (buyer_id=$1 OR seller_id=$1)
        AND o.status<>'CANCELLED' AND NOT EXISTS(SELECT 1 FROM order_hidden h WHERE h.order_id=o.id AND h.user_id=$1)) orders`, [user.id]),
  ]);
  const views=await loadImageViews(pool,[result[0].rows[0].avatar,...result[2].rows.flatMap(g=>[g.images[0],g.avatar]),...result[3].rows.map(o=>o.snapshot.image)]);
  const wallet = result[1].rows[0];
  const holds=await paymentHolds(pool,user.id);
  const spendablePoints = Number(wallet.spendable)-holds.consumption;
  const frozenPoints = Number(wallet.sale_frozen) + Number(wallet.withdrawal_frozen);
  const lots=await balances(pool,user.id);
  const tradingPoints=lots.trading,withdrawablePoints=lots.eligible,coolingPoints=lots.cooling;
  const chats = new Map();
  const policy=await rules(pool);
  const settings=await controls(pool);
  const alerts=light?{rows:[]}:await pool.query('SELECT n.id,n.order_id,n.kind,n.content,n.created_at,o.buyer_id,o.payment_channel FROM notifications n JOIN orders o ON o.id=n.order_id WHERE n.user_id=$1 AND NOT(o.seller_id=$1 AND o.status=\'CANCELLED\') ORDER BY n.id DESC LIMIT 100',[user.id]);
  for (const m of result[5].rows) {
    const id = m.sender_id === user.id ? m.recipient_id : m.sender_id;
    if (!chats.has(id)) chats.set(id, { userId: id, name: m.nickname, avatar: m.avatar || '/static/avatar1.png', messages: [] });
    chats.get(id).messages.push({ id: String(m.id), from: m.sender_id === user.id ? 0 : 1, content: m.content, time: time(m.created_at), read: Boolean(m.read_at) });
  }
  return {buyerSubscription,merchantSubscription,merchantPermission:await quotaSummary(pool,user.id), profile:{...profileView({...result[0].rows[0],support_only:user.support_only}),avatarThumb:views.get(result[0].rows[0].avatar)?.avatarUrl || result[0].rows[0].avatar}, wallet: { spendablePoints,paymentHeldPoints:holds.consumption+holds.income, frozenPoints:frozenPoints+lots.held+holds.consumption+holds.income, tradingPoints,withdrawablePoints,coolingPoints,totalPoints:Number(wallet.spendable)+frozenPoints+Number(wallet.withdrawable) },
    goodsHidden,listings: result[2].rows.map(g=>goodView(g,views)), orders: result[3].rows.map((o) => orderView(o, user.id,views)),
    withdrawals: result[4].rows.map(withdrawalView), chats: [...chats.values()], popularWords: result[6].rows.map((s) => s.term),
    counts: Object.fromEntries(Object.entries(result[7].rows[0]).map(([key,value]) => [key,Number(value)])),
    light,inbox:await inboxSummary(user,pool),serverTime:Date.now(),paymentCapabilities:{wechat:wechatCollectionEnabled(process.env,user.id)},rules:policy,supportWechat:settings.support_wechat,withdrawalPolicy:{feeBps:settings.withdraw_fee_bps,minimum:settings.withdraw_min,maximum:settings.withdraw_max,dailyMaximum:settings.withdraw_daily_max,dailyCount:settings.withdraw_daily_count}, notifications:alerts.rows.map(n=>({id:String(n.id),order_id:n.order_id,kind:n.kind,content:orderNotificationText(n,n.kind,n.buyer_id===user.id?'buyer':'seller',n.content),created_at:n.created_at,createdAt:time(n.created_at)})) };
  }, true);
}
