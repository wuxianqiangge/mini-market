import {legalDocument,legalVersions,acceptLegal,withdrawLegal,requireCurrentLegal,currentLegal} from './legal.js';
import http from 'node:http';
import {commissions} from './commissions.js';
import {acceptCommissionSubscription,createCommissionReminderProcessor} from './commissionReminders.js';
import pg from 'pg';
import {respondRefund} from './refundNegotiation.js';
import {createRealtime} from './realtime.js';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { pool, transaction } from './db.js';
import { fail, hash, authenticate, login, requireId, requireProfile, idempotent } from './security.js';
import { checkout, ship, receipt, withdraw, processWithdrawal } from './trading.js';
import { saveProfile, listing, status, catalog, goodView, orderView, popularSearches,merchantReputations } from './catalog.js';
import { snapshot } from './snapshot.js';
import {goodsVisibility} from './goodsVisibility.js';
import { upload } from './images.js';
import { myListings, myOrders, myWithdrawals } from './history.js';
import { withdrawalHistory, withdrawalAudit, adminOrders, orderAudit, orderPaymentAudit, platformAudit, loginAudit } from './admin.js';
import {cachedIntegrityReport, integrityReport } from './integrity.js';
import {feePeriods} from './feePeriods.js';
import {hideListings,ownLedger,ownLedgerEntry} from './personalVisibility.js';
import { pay, cancel, dispute, resolveDispute } from './orders.js';
import { controls,saveControls,saveControlGroup,emergencyPause,emergencyResume } from './controls.js';
import { riskQueue,reviewRisk } from './risk.js';
import { rules, saveRules } from './rules.js';
import { createMessaging } from './messaging.js';
import { adminUsers,adminGoods,adminLedger,adminUnshelf,adminRestriction,adminReleaseCancelGuard } from './operations.js';
import { loadImageViews } from './imageViews.js';
import {prepayWechat,syncWechat,wechatNotification} from './wechatOrders.js';
import { paymentConfigurationStatus } from './wechatPay.js';
import { createAdminAuth } from './adminAuth.js';
import { bindPhone, revealPhone, phoneConfigurationStatus } from './phone.js';
import { readAllOrderNotifications,inboxSummary, orderNotifications, readOrderNotifications, notificationConfiguration, notificationThreads, notificationHistory, readNotificationThread } from './inbox.js';
import {overview,userOrderSummary,invalidateOverview} from './workspace.js';
import {closureReview,closeAccount,restoreAccount} from './closureReview.js';
import {adminAttention,invalidateAdminAttention} from './adminAttention.js';
import {siteSetting,saveSiteSetting,publicAnnouncement,buyerSubscriptionConfig} from './siteSettings.js';
import {acceptBuyerSubscription,buyerNotificationStatus} from './buyerSubscriptions.js';
import {acceptMerchantSubscription,merchantNotificationStatus} from './merchantReminders.js';
import {createMerchantReminderProcessor} from './merchantReminderWorker.js';
import {createBuyerReminderWorker} from './buyerReminderWorker.js';
import {sharedWechatApi} from './wechatApi.js';
import {accountFunds,correctFunds,setIncomeHold,adminRefundReview,initiateAdminRefund} from './adminFunds.js';
import {merchantBusiness,businessFees,getMerchantRules,saveMerchantRules,merchantDiagnostics} from './adminMerchant.js';
import {quotaSummary,saveMerchantPermission} from './merchantQuota.js';
import {reviewEligibility,submitReview,moderateReview,adminReviews} from './reviews.js';
import {merchantProfile,merchantReviews,merchantGoods} from './merchantProfile.js';
import {adminMerchantRanking} from './merchantRanking.js';
import {invalidatePopularSearches} from './popularSearches.js';
import {ownPayoutAuthorization,beginPayoutAuthorization,syncPayoutAuthorization,closePayoutAuthorization,payoutAuthorizationNotification} from './payoutAuthorization.js';
import {payoutConfiguration} from './payoutPolicy.js';
import {payoutPreflight,approvePayout,resumePayout,manualPayoutFallback,switchPayoutChannel,cancelPayout,rejectPayout,queryPayout,claimPayout,preparePayout,applyPayoutResult,recordPayoutError} from './payouts.js';
import {createPayoutWorker} from './payoutWorker.js';
import {configuredWechatPayoutClient} from './wechatPayoutClient.js';
const payoutWorker=createPayoutWorker({claim:claimPayout,prepare:preparePayout,provider:configuredWechatPayoutClient,applyResult:applyPayoutResult,recordError:recordPayoutError});
const reminderClient={request:(...args)=>sharedWechatApi().request(...args)};
const merchantReminders=createMerchantReminderProcessor({pool,transaction,getConfig:()=>siteSetting('merchant_notifications'),client:reminderClient});
const commissionReminders=createCommissionReminderProcessor({pool,transaction,client:reminderClient,getState:async()=>(await siteSetting('merchant_notifications')).settings.state});
const buyerWorker=createBuyerReminderWorker({pool,transaction,getConfig:()=>siteSetting('buyer_notifications'),client:reminderClient,processExtra:async stopped=>{await merchantReminders(stopped);await commissionReminders(stopped);}});
const adminAuth=createAdminAuth({pool});
const messaging=createMessaging({pool,transaction,idempotent,fail,requireId,requireProfile});

for (const name of ['DATABASE_URL', 'PUBLIC_BASE_URL', 'ADMIN_TOKEN']) {
  if (!process.env[name]) throw new Error(`Missing server setting: ${name}`);
}
if (process.env.ADMIN_TOKEN.length < 48) throw new Error('ADMIN_TOKEN must be at least 48 characters');
if (!/^https:\/\/[a-zA-Z0-9.-]+$/.test(process.env.PUBLIC_BASE_URL)) throw new Error('PUBLIC_BASE_URL requires an HTTPS domain without trailing slash');
const limits = new Map();
function rateLimit(key, maximum = 120) {
  const minute = Math.floor(Date.now() / 60000);
  const previous = limits.get(key);
  const next = previous?.minute === minute ? { minute, count: previous.count + 1 } : { minute, count: 1 };
  limits.set(key, next);
  if (next.count > maximum) fail('操作过于频繁，请稍后再试', 429);
}
setInterval(() => { const minute = Math.floor(Date.now() / 60000); for (const [key, value] of limits) if (value.minute < minute) limits.delete(key); }, 60000).unref();
async function readBody(req, binary = false) {
  const max = binary ? 49999 : 32768;
  if (Number(req.headers['content-length']) > max) fail('请求内容过大', 413);
  const chunks = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > max) fail('请求内容过大', 413); chunks.push(chunk); }
  const buffer = Buffer.concat(chunks);
  if (binary) return buffer;
  try { const value = JSON.parse(buffer.toString() || '{}'); if (!value || Array.isArray(value) || typeof value !== 'object') fail('请求格式无效'); return value; }
  catch { fail('请求格式无效'); }
}
function send(res, data, statusCode = 200) {
  if(res.adminMutation && statusCode>=200 && statusCode<300){invalidateAdminAttention();invalidateOverview();}
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}
async function handle(req, res, admin = false) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname; const method = req.method;
    // Nginx overwrites this header; direct API access is bound to loopback only.
    rateLimit(`ip:${req.headers['x-real-ip'] || req.socket.remoteAddress}`, 240);
    if (!admin && method === 'GET' && p === '/health') { await pool.query('SELECT 1'); return send(res, { ok: true }); }
    if (admin) {
      const remote=req.headers['x-admin-remote']==='1';
      if(remote && p==='/auth/login' && method==='POST')return send(res,await adminAuth.login(req,res,await readBody(req)));
      if(remote && p==='/auth/session' && method==='GET')return send(res,adminAuth.session(req));
      if(remote && p==='/auth/logout' && method==='POST')return send(res,adminAuth.logout(req,res));
      if(remote && p==='/auth/reauth' && method==='POST')return send(res,await adminAuth.reauth(req,await readBody(req)));
      if (method === 'GET' && p === '/') {
        let file='../admin.html';
        if(remote){try{adminAuth.session(req);}catch{file='../admin-login.html';}}
        const html=await readFile(new URL(file, import.meta.url));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': `default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob: ${process.env.PUBLIC_BASE_URL}; frame-ancestors 'none'` });
        return res.end(html);
      }
      const supplied = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!remote && !timingSafeEqual(Buffer.from(hash(supplied)), Buffer.from(hash(process.env.ADMIN_TOKEN)))) fail('管理员认证失败', 401);
      const actor = remote?adminAuth.authorize(req,{touch:p!=='/attention'}):'server-admin';
      res.adminMutation=method==='POST';
      if(p==='/commissions'&&method==='GET')return send(res,await commissions.list(null,url.searchParams,true));
      if(p==='/commission-settings'&&method==='GET')return send(res,await commissions.settings());
      if(p==='/commission-settings'&&method==='POST')return send(res,await commissions.saveSettings(await readBody(req),actor));
      const commissionAdmin=p.match(/^\/commissions\/([^/]+)(?:\/(moderation))?$/);
      if(commissionAdmin&&method==='GET')return send(res,await commissions.detail(null,commissionAdmin[1],true));
      if(commissionAdmin&&commissionAdmin[2]&&method==='POST')return send(res,await commissions.moderate(commissionAdmin[1],await readBody(req),actor));
      if(p==='/merchant-diagnostics'&&method==='GET')return send(res,await merchantDiagnostics());
      if(p==='/merchant-ranking'&&method==='GET')return send(res,await adminMerchantRanking(url.searchParams));
      if(p==='/reviews'&&method==='GET')return send(res,await adminReviews(url.searchParams));
      const moderation=p.match(/^\/reviews\/([^/]+)\/moderation$/);if(moderation&&method==='POST')return send(res,await moderateReview(moderation[1],await readBody(req),actor));
      if(p==='/fee-periods'&&method==='GET')return send(res,await feePeriods(url.searchParams));
      if(p==='/business-fees'&&method==='GET')return send(res,await businessFees());
      if(p==='/merchant-rules'){if(method==='GET')return send(res,await getMerchantRules());if(method==='POST')return send(res,await saveMerchantRules(await readBody(req),actor));}
      const merchantUser=p.match(/^\/users\/([^/]+)\/(business|merchant-permission)$/);
      if(merchantUser){const id=requireId(merchantUser[1]);if(method==='GET')return send(res,merchantUser[2]==='business'?await merchantBusiness(id):await transaction(db=>quotaSummary(db,id),true));if(method==='POST'&&merchantUser[2]==='merchant-permission')return send(res,await saveMerchantPermission(id,await readBody(req),actor));}
      if(p==='/attention' && method==='GET'){rateLimit('admin-attention',30);return send(res,await adminAttention({check:url.searchParams.get('check')==='1'}));}
      if(p==='/realtime-status' && method==='GET')return send(res,realtime.status());
      const closeMatch=p.match(/^\/users\/([^/]+)\/close$/);if(closeMatch && method==='POST'){const result=await closeAccount(closeMatch[1],await readBody(req),actor);invalidatePopularSearches();return send(res,result);}
      const restoreMatch=p.match(/^\/users\/([^/]+)\/restore$/);if(restoreMatch && method==='POST'){rateLimit('admin-restore:'+actor,10);const result=await restoreAccount(restoreMatch[1],await readBody(req),actor);invalidatePopularSearches();return send(res,result);}
      const fundMatch=p.match(/^\/users\/([^/]+)\/funds(?:\/(correct|holds)\/?([^/]*)?)?$/);
      if(fundMatch){const id=requireId(fundMatch[1]);if(method==='GET' && !fundMatch[2])return send(res,await accountFunds(id));if(method==='POST' && fundMatch[2]==='correct'){rateLimit('admin-correction:'+actor,10);return send(res,await correctFunds(id,await readBody(req),actor));}if(method==='POST' && fundMatch[2]==='holds' && fundMatch[3])return send(res,await setIncomeHold(id,fundMatch[3],await readBody(req),actor));}
      const adminRefund=p.match(/^\/orders\/([^/]+)\/admin-refund$/);if(adminRefund){if(method==='GET')return send(res,await adminRefundReview(adminRefund[1]));if(method==='POST'){rateLimit('admin-refund:'+actor,10);return send(res,await initiateAdminRefund(adminRefund[1],await readBody(req),actor));}}
      const closureMatch=p.match(/^\/users\/([^/]+)\/closure-review$/);if(closureMatch && method==='GET')return send(res,await closureReview(closureMatch[1]));
      if(p==='/overview' && method==='GET')return send(res,await overview());
      const userOrdersMatch=p.match(/^\/users\/([^/]+)\/orders$/);if(userOrdersMatch && method==='GET'){const userId=requireId(userOrdersMatch[1]);url.searchParams.set('userId',userId);return send(res,{summary:await userOrderSummary(userId),...await adminOrders(url.searchParams)});}
      if(p==='/contact-config' && method==='GET')return send(res,{phone:phoneConfigurationStatus(),notifications:{...notificationConfiguration(),buyerSubscription:await buyerSubscriptionConfig()}});
      if(p==='/goods-visibility' && method==='GET')return send(res,await goodsVisibility.config({fresh:true}));
      if(p==='/goods-visibility' && method==='POST')return send(res,await goodsVisibility.save(await readBody(req),actor));
      if(p==='/home-announcement' && method==='GET')return send(res,await siteSetting('announcement',{fresh:true}));
      if(p==='/home-announcement' && method==='POST')return send(res,await saveSiteSetting('announcement',await readBody(req),actor));
      if(p==='/buyer-notifications' && method==='GET')return send(res,await buyerNotificationStatus());
      if(p==='/merchant-notifications' && method==='GET')return send(res,await merchantNotificationStatus());
      if(p==='/merchant-notifications' && method==='POST'){const result=await saveSiteSetting('merchant_notifications',await readBody(req),actor);buyerWorker.kick();return send(res,result);}
      if(p==='/buyer-notifications' && method==='POST'){const result=await saveSiteSetting('buyer_notifications',await readBody(req),actor);buyerWorker.kick();return send(res,result);}
      const phoneMatch=p.match(/^\/users\/([^/]+)\/phone$/);if(phoneMatch && method==='POST'){rateLimit('admin-phone:'+actor,10);return send(res,await revealPhone(phoneMatch[1],actor,(await readBody(req)).reason));}
      if(p==='/payment-config' && method==='GET')return send(res,await paymentConfigurationStatus());
      const paymentAuditMatch=p.match(/^\/orders\/([^/]+)\/payment$/);if(paymentAuditMatch && method==='GET')return send(res,await orderPaymentAudit(paymentAuditMatch[1]));
      if(p==='/controls' && method==='GET')return send(res,await controls(pool));
      if(p==='/controls/group' && method==='POST')return send(res,await saveControlGroup(await readBody(req),actor));
      if(p==='/controls' && method==='POST')return send(res,await saveControls(await readBody(req),actor,{requireExpected:true}));
      if(p==='/controls/resume' && method==='POST')return send(res,await emergencyResume(await readBody(req),actor));
      if(p==='/controls/pause' && method==='POST')return send(res,await emergencyPause(await readBody(req),actor));
      if(p==='/platform-audit' && method==='GET')return send(res,await platformAudit(url.searchParams));
      if(p==='/login-audit' && method==='GET')return send(res,await loginAudit(url.searchParams));
      if(p==='/risks' && method==='GET')return send(res,await riskQueue(url.searchParams));
      if(p==='/users' && method==='GET')return send(res,await adminUsers(url.searchParams,actor));
      if(p==='/goods' && method==='GET')return send(res,await adminGoods(url.searchParams));
      if(p==='/ledger' && method==='GET')return send(res,await adminLedger(url.searchParams));
      if(p==='/monitor' && method==='GET'){try{const status=JSON.parse(await readFile('/var/lib/mini-market/monitor/status.json','utf8'));return send(res,{...status,stale:!Number.isFinite(Date.parse(status.checkedAt))||Date.now()-Date.parse(status.checkedAt)>900000});}catch{return send(res,{available:false,message:'尚无监测结果，请检查定时监测服务'});}}
      if(p==='/jobs' && method==='GET')return send(res,(await pool.query("SELECT f.*,o.status,o.public_no FROM order_job_failures f JOIN orders o ON o.id=f.order_id WHERE o.status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING') ORDER BY f.updated_at DESC LIMIT 50")).rows);
      const adminGoodsMatch=p.match(/^\/goods\/([^/]+)\/unshelf$/);if(adminGoodsMatch && method==='POST')return send(res,await adminUnshelf(adminGoodsMatch[1],await readBody(req),actor));
      const adminUserMatch=p.match(/^\/users\/([^/]+)\/restrictions$/);if(adminUserMatch && method==='POST')return send(res,await adminRestriction(adminUserMatch[1],await readBody(req),actor));
      const cancelGuardMatch=p.match(/^\/users\/([^/]+)\/cancel-guard\/release$/);if(cancelGuardMatch && method==='POST'){rateLimit('admin-cancel-release:'+actor,10);return send(res,await adminReleaseCancelGuard(cancelGuardMatch[1],await readBody(req),actor));}
      const riskMatch=p.match(/^\/risks\/([^/]+)\/review$/);
      if(riskMatch && method==='POST')return send(res,await reviewRisk(riskMatch[1],actor,(await readBody(req)).note));
      if (p==='/rules' && method==='GET') return send(res,await rules(pool));
      if (p==='/rules' && method==='POST') return send(res,await saveRules(await readBody(req),actor));
      if (p==='/orders' && method==='GET') return send(res,await adminOrders(url.searchParams));
      const orderMatch=p.match(/^\/orders\/([^/]+)\/(audit|resolve)$/);
      if (orderMatch && method==='GET' && orderMatch[2]==='audit') return send(res,await orderAudit(orderMatch[1]));
      if (orderMatch && method==='POST' && orderMatch[2]==='resolve') { if(process.env.REFUND_NEGOTIATION_ENABLED==='false')fail('售后处理维护中，请稍后重试',503);const body=await readBody(req);if(!Number.isInteger(body.disputeRevision) || body.disputeRevision<0)fail('请刷新后台后再处理此申请',409);return send(res,await resolveDispute(orderMatch[1],body.action,body.note,actor,body.disputeRevision)); }
      if (p === '/withdrawals' && method === 'GET') return send(res, await withdrawalHistory(url.searchParams));
      if(p==='/payout-config'&&method==='GET')return send(res,payoutConfiguration());
      const payoutMatch=p.match(/^\/withdrawals\/([^/]+)\/payout\/(preflight|approve|retry|resume|manual|channel|cancel|reject|query)$/);
      if(payoutMatch){const id=requireId(payoutMatch[1]),action=payoutMatch[2];rateLimit('admin-payout:'+actor,20);
        if(action==='preflight'&&method==='GET')return send(res,await payoutPreflight(id,{resume:url.searchParams.get('resume')==='1',manual:url.searchParams.get('manual')==='1',targetChannel:url.searchParams.get('target')}));
        if(method==='POST'&&action!=='preflight'){const body=await readBody(req);const result=action==='reject'?await rejectPayout(id,body,actor):action==='query'?await queryPayout(id):action==='cancel'?await cancelPayout(id,body,actor):action==='channel'?await switchPayoutChannel(id,body,actor):action==='resume'?await resumePayout(id,body,actor):action==='manual'?await manualPayoutFallback(id,body,actor):await approvePayout(id,body,actor);payoutWorker.kick();return send(res,result);}
      }
      if(p==='/integrity/latest'&&method==='GET')return send(res,await cachedIntegrityReport());
      if (p === '/integrity' && method === 'GET') { rateLimit('admin-integrity', 5); return send(res, await integrityReport()); }
      const auditMatch = p.match(/^\/withdrawals\/([^/]+)\/audit$/);
      if (auditMatch && method === 'GET') return send(res, await withdrawalAudit(auditMatch[1]));
      const match = p.match(/^\/withdrawals\/([^/]+)$/);
      if (match && method === 'POST') { const body = await readBody(req); return send(res, await processWithdrawal(match[1], body.action, body.note, actor, body.evidence,{required:true,token:body.reviewToken})); }
      fail('接口不存在', 404);
    }
    if(p==='/api/payments/wechat/payout-authorization-notify'&&method==='POST'){await payoutAuthorizationNotification(req.headers,(await readBody(req,true)).toString('utf8'));res.writeHead(204);return res.end();}
    if(method==='POST' && ['/api/payments/wechat/payment-notify','/api/payments/wechat/refund-notify'].includes(p)){await wechatNotification(req.headers,(await readBody(req,true)).toString('utf8'),p.endsWith('payment-notify')?'payment':'refund');res.writeHead(204);return res.end();}
    if (p === '/api/login' && method === 'POST') { rateLimit(`login:${req.headers['x-real-ip'] || req.socket.remoteAddress}`, 20);const body=await readBody(req);return send(res,await login(body.code,hash(process.env.ADMIN_TOKEN+':'+(req.headers['x-real-ip']||req.socket.remoteAddress)),body)); }
    if(p==='/api/home-announcement' && method==='GET')return send(res,await publicAnnouncement());
    if(['GET','POST'].includes(method)&&/^\/api\/commissions(?:\/[^/]+(?:\/(?:claim|response|subscription|checkout))?)?$/.test(p)&&await goodsVisibility.hidden()){
      if(method==='GET'&&p==='/api/commissions')return send(res,{items:[],nextCursor:null,hidden:true});
      if(method==='GET'&&p!=='/api/commissions/settings')fail('委托悬赏暂时隐藏，请稍后再试',404);
      fail('委托悬赏暂时关闭，已有订单请到订单页继续处理',503);
    }
    // Applies to every user, including direct links and old clients. Keep arrays
    // compatible with the existing catalog/search response contracts.
    if(method==='GET'&&(p==='/api/goods'||p==='/api/searches/popular'||/^\/api\/goods\/[^/]+(?:\/status)?$/.test(p)||/^\/api\/merchants\/[^/]+\/goods$/.test(p))&&await goodsVisibility.hidden()){
      if(p==='/api/goods'||p==='/api/searches/popular')return send(res,[]);
      if(p.startsWith('/api/merchants/'))return send(res,{items:[],nextCursor:null,hidden:true});
      fail('商品展示暂时关闭，请稍后再试',404);
    }
    if(p==='/api/legal/document'&&method==='GET')return send(res,await legalDocument(url.searchParams));
    if(p==='/api/legal/versions'&&method==='GET')return send(res,await legalVersions(url.searchParams));
    if(method==='GET'&&!/^Bearer [a-f0-9]{64}$/.test(req.headers.authorization||'')){
      if(p==='/api/commissions/settings')return send(res,await commissions.settings());
      if(p==='/api/commissions')return send(res,await commissions.list(null,url.searchParams));
      const commissionPublic=p.match(/^\/api\/commissions\/([^/]+)$/);if(commissionPublic)return send(res,await commissions.detail(null,commissionPublic[1]));
      if(p==='/api/goods')return send(res,await catalog(null,url.searchParams));
      if(p==='/api/searches/popular')return send(res,await popularSearches());
      const merchant=p.match(/^\/api\/merchants\/([^/]+)(?:\/(reviews|goods))?$/);if(merchant){const id=requireId(merchant[1]);return send(res,merchant[2]==='reviews'?await merchantReviews(id,url.searchParams):merchant[2]==='goods'?await merchantGoods(id,url.searchParams):await merchantProfile(null,id));}
      const detail=p.match(/^\/api\/goods\/([^/]+)$/);if(detail){const id=requireId(detail[1]),row=(await pool.query("SELECT g.*,CASE WHEN u.public_profile_at IS NOT NULL THEN u.nickname ELSE '藏家'||u.public_no::text END nickname,CASE WHEN u.public_profile_at IS NOT NULL THEN u.avatar ELSE '' END avatar FROM goods g JOIN users u ON u.id=g.seller_id WHERE g.id=$1 AND g.status='on-sale' AND g.stock>0 AND g.owner_hidden_at IS NULL AND u.closed_at IS NULL",[id])).rows[0];if(!row)fail('商品已下架或不存在',404);const views=await loadImageViews(pool,[...row.images,row.avatar]),rep=(await merchantReputations(pool,[row.seller_id])).get(row.seller_id);return send(res,{...goodView(row,views),...rep});}
    }
    const user = await authenticate(req);
    if(p==='/api/commissions/settings'&&method==='GET')return send(res,await commissions.settings());
    if(p==='/api/commissions'&&method==='GET')return send(res,await commissions.list(user,url.searchParams));
    if(p==='/api/commissions'&&method==='POST'){rateLimit('commission-publish:'+user.id,6);return send(res,await commissions.create(user,await readBody(req),req.headers['idempotency-key']));}
    const commissionMatch=p.match(/^\/api\/commissions\/([^/]+)(?:\/(claim|response|action|checkout|subscription))?$/);
    if(commissionMatch){
      const id=requireId(commissionMatch[1]),operation=commissionMatch[2];
      if(method==='GET'&&!operation)return send(res,await commissions.detail(user,id));
      if(method==='POST'&&operation){
        rateLimit('commission-action:'+user.id,20);const body=await readBody(req),requestId=req.headers['idempotency-key'];
        if(operation==='claim'){const result=await commissions.claim(user,id,body,requestId);buyerWorker.kick();return send(res,result);}
        if(operation==='subscription'){const result=await acceptCommissionSubscription(user,id,body);buyerWorker.kick();return send(res,result);}
        if(operation==='response')return send(res,await commissions.respond(user,id,body));
        if(operation==='action')return send(res,await commissions.action(user,id,body));
        if(operation==='checkout')return send(res,await commissions.checkout(user,id,body,requestId));
      }
    }
    if(p==='/api/legal/consent'&&method==='POST'){rateLimit('legal:'+user.id,6);return send(res,await acceptLegal(user,await readBody(req)));}
    if(p==='/api/legal/withdraw'&&method==='POST'){rateLimit('legal:'+user.id,6);await readBody(req);return send(res,await withdrawLegal(user));}
    if(p==='/api/payout-authorization'&&method==='GET')return send(res,await ownPayoutAuthorization(user));
    if(['/api/payout-authorization','/api/payout-authorization/sync','/api/payout-authorization/close'].includes(p)&&method==='POST'){
      rateLimit('payout-auth:'+user.id,6);await readBody(req);return send(res,p.endsWith('/sync')?await syncPayoutAuthorization(user):p.endsWith('/close')?await closePayoutAuthorization(user):await beginPayoutAuthorization(user));
    }
    rateLimit(`user:${user.id}`);
    const key = req.headers['idempotency-key'];
    const merchantPage=p.match(/^\/api\/merchants\/([^/]+)(?:\/(reviews|goods))?$/);if(merchantPage&&method==='GET'){const id=requireId(merchantPage[1]);return send(res,merchantPage[2]==='reviews'?await merchantReviews(id,url.searchParams):merchantPage[2]==='goods'?await merchantGoods(id,url.searchParams):await merchantProfile(user,id));}
    const orderReview=p.match(/^\/api\/orders\/([^/]+)\/review$/);if(orderReview){if(method==='GET')return send(res,await reviewEligibility(user,orderReview[1]));if(method==='POST'){rateLimit('review:'+user.id,10);return send(res,await submitReview(user,orderReview[1],await readBody(req),key));}}
    if(p==='/api/merchant-permission'&&method==='GET')return send(res,await transaction(db=>quotaSummary(db,user.id),true));
    if(p==='/api/buyer-subscriptions' && method==='POST'){rateLimit('buyer-subscriptions:'+user.id,10);return send(res,await acceptBuyerSubscription(user,await readBody(req)));}
    if(p==='/api/merchant-subscriptions' && method==='POST'){rateLimit('merchant-subscriptions:'+user.id,110);const result=await acceptMerchantSubscription(user,await readBody(req));buyerWorker.kick();return send(res,result);}
    if(p==='/api/profile/phone' && method==='POST'){rateLimit('phone:'+user.id,5);return send(res,await bindPhone(user,await readBody(req)));}
    if(p==='/api/notification-threads' && method==='GET')return send(res,await notificationThreads(user,url.searchParams));
    const threadMatch=p.match(/^\/api\/notification-threads\/([^/]+)\/(history|read)$/);if(threadMatch){if(method==='GET' && threadMatch[2]==='history')return send(res,await notificationHistory(user,threadMatch[1],url.searchParams));if(method==='POST' && threadMatch[2]==='read')return send(res,await readNotificationThread(user,threadMatch[1],await readBody(req)));}
    if(p==='/api/notifications/read-all' && method==='POST')return send(res,await readAllOrderNotifications(user));
    if(p==='/api/inbox-summary' && method==='GET')return send(res,await inboxSummary(user));
    if(p==='/api/notifications' && method==='GET')return send(res,await orderNotifications(user,url.searchParams));
    if(p==='/api/notifications/read' && method==='POST')return send(res,await readOrderNotifications(user,await readBody(req)));
    if(p==='/api/searches/popular' && method==='GET')return send(res,await popularSearches());
    if (p === '/api/snapshot' && method === 'GET') return send(res, await snapshot(user,{light:url.searchParams.get('light')==='1'}));
    if (p === '/api/my/listings' && method === 'GET') return send(res, await goodsVisibility.hidden()?{items:[],nextCursor:null,serverTime:Date.now(),hidden:true}:await myListings(user, url.searchParams));
    if(p==='/api/my/listings/hide' && method==='POST')return send(res,await hideListings(user,await readBody(req)));
    const ledgerEntry=p.match(/^\/api\/my\/ledger\/([0-9]+)$/);if(ledgerEntry&&method==='GET')return send(res,await ownLedgerEntry(user,ledgerEntry[1]));
    if(p==='/api/my/ledger' && method==='GET')return send(res,await ownLedger(user,url.searchParams));
    if (p === '/api/my/orders' && method === 'GET') return send(res, await myOrders(user, url.searchParams));
    if (p === '/api/my/withdrawals' && method === 'GET') return send(res, await myWithdrawals(user, url.searchParams));
    if (p === '/api/profile' && method === 'PUT') return send(res, await saveProfile(user, await readBody(req)));
    if (p === '/api/images' && method === 'POST') {requireCurrentLegal(user); rateLimit(`image:${user.id}`, 12); return send(res, await upload(user, await readBody(req, true))); }
    if (p === '/api/goods' && method === 'GET') return send(res, await catalog(user, url.searchParams));
    if (p === '/api/goods' && method === 'POST') return send(res, await listing(user, await readBody(req), null, key));
    let match = p.match(/^\/api\/goods\/([^/]+)(?:\/(status))?$/);
    if (match) {
      const id = requireId(match[1]);
      if (method === 'GET') {
        const { rows } = await pool.query("SELECT g.*,CASE WHEN u.public_profile_at IS NOT NULL OR u.id=$2 THEN u.nickname ELSE '藏家'||u.public_no::text END nickname,CASE WHEN u.public_profile_at IS NOT NULL OR u.id=$2 THEN u.avatar ELSE '' END avatar FROM goods g JOIN users u ON u.id=g.seller_id WHERE g.id=$1 AND u.closed_at IS NULL AND g.owner_hidden_at IS NULL AND (g.status='on-sale' OR g.seller_id=$2)", [id, user.id]);
        if (!rows.length) fail('商品已下架或不存在', 404);
        const views=await loadImageViews(pool,[...rows[0].images,rows[0].avatar]),reputation=(await merchantReputations(pool,[rows[0].seller_id])).get(rows[0].seller_id);return send(res,{...goodView(rows[0],views),...reputation});
      }
      if (method === 'PUT') return send(res, match[2] ? await status(user, id, (await readBody(req)).status) : await listing(user, await readBody(req), id, key));
    }
    const orderDetail=p.match(/^\/api\/orders\/([^/]+)$/);if(orderDetail && method==='GET'){const id=requireId(orderDetail[1]);const {rows}=await pool.query('SELECT o.*,(SELECT closed_at FROM users WHERE id=o.buyer_id) buyer_closed_at,(SELECT closed_at FROM users WHERE id=o.seller_id) seller_closed_at FROM orders o WHERE o.id=$1 AND (o.buyer_id=$2 OR o.seller_id=$2)',[id,user.id]);if(!rows.length || (rows[0].seller_id===user.id && rows[0].status==='CANCELLED'))fail('订单不存在',404);const views=await loadImageViews(pool,[rows[0].snapshot.image]);return send(res,orderView(rows[0],user.id,views));}
    const cashMatch=p.match(/^\/api\/orders\/([^/]+)\/wechat\/(prepay|sync)$/);if(cashMatch && method==='POST'){const id=requireId(cashMatch[1]);return send(res,await (cashMatch[2]==='prepay'?prepayWechat(user,id,await readBody(req)):syncWechat(user,id)));}
    if (p === '/api/checkout' && method === 'POST') return send(res, await checkout(user, await readBody(req), key));
    match = p.match(/^\/api\/orders\/([^/]+)\/(ship|receipt|hide|pay|cancel|dispute|refund-response)$/);
    if (match && method === 'POST') {
      const id = requireId(match[1]);
      if (match[2]==='pay') return send(res,await pay(user,id,await readBody(req)));
      if (match[2]==='cancel') return send(res,await cancel(user,id));
      if(match[2]==='refund-response')return send(res,await respondRefund(user,id,await readBody(req)));
      if (match[2]==='dispute'){if(process.env.REFUND_NEGOTIATION_ENABLED==='false')fail('售后处理维护中，请稍后重试',503);const body=await readBody(req);if(!Number.isInteger(body.disputeRevision) || body.disputeRevision<0)fail('请更新小程序并刷新订单后再提交申请',409);return send(res,await dispute(user,id,body));}
      if (match[2] === 'ship') return send(res, await ship(user, id, await readBody(req)));
      if (match[2] === 'receipt') return send(res, await receipt(user, id));
      const { rowCount } = await pool.query("INSERT INTO order_hidden(order_id,user_id) SELECT id,$2 FROM orders WHERE id=$1 AND status IN ('COMPLETED','CANCELLED','REFUNDED') AND (buyer_id=$2 OR seller_id=$2) ON CONFLICT DO NOTHING", [id, user.id]);
      if (!rowCount) { const { rows } = await pool.query('SELECT 1 FROM order_hidden WHERE order_id=$1 AND user_id=$2', [id, user.id]); if (!rows.length) fail('只能删除自己的已完成、已取消或已退款订单', 403); }
      return send(res, true);
    }
    if (p === '/api/withdrawals' && method === 'POST') return send(res, await withdraw(user, await readBody(req), key));
    if (p === '/api/recharge' && method === 'POST') fail('尚未配置微信支付商户，充值暂未开放', 503);
    if(p==='/api/messages/conversations' && method==='GET')return send(res,await messaging.conversations(user,url.searchParams));
    const prefMatch=p.match(/^\/api\/messages\/([^/]+)\/preference$/);if(prefMatch&&method==='POST')return send(res,await messaging.preference(user,prefMatch[1],await readBody(req)));
    const messagesMatch=p.match(/^\/api\/messages\/([^/]+)(?:\/(read))?$/);
    if(messagesMatch && method==='GET' && !messagesMatch[2]){const peer=requireId(messagesMatch[1]);if((await pool.query('SELECT closed_at FROM users WHERE id=$1',[peer])).rows[0]?.closed_at)fail('该用户已注销，历史业务请联系管理员',410);return send(res,await messaging.conversationMessages(user,peer,url.searchParams));}
    if(messagesMatch && method==='POST' && messagesMatch[2]==='read')return send(res,await messaging.readMessages(user,messagesMatch[1],(await readBody(req)).seenId));
    if(p==='/api/messages' && method==='POST'){const body=await readBody(req);if(!currentLegal(user)){const peer=requireId(body.userId);if(!(await pool.query('SELECT 1 FROM orders WHERE (buyer_id=$1 AND seller_id=$2) OR (buyer_id=$2 AND seller_id=$1) LIMIT 1',[user.id,peer])).rowCount)requireCurrentLegal(user);}return send(res,await messaging.sendMessage(user,body,key));}
    fail('接口不存在', 404);
  } catch (error) {
    const code = error.status || (['23505', '40P01', '55P03', '57014'].includes(error.code) ? 409 : 500);
    if (code === 500) console.error('API failure', error.code || error.name); // Never log credentials or request bodies.
    send(res, { error: code === 500 ? '服务暂不可用，请稍后重试' : (error.status ? error.message : '操作冲突，请刷新重试'),...(error.publicCode?{code:error.publicCode}:{}),...(error.publicCode==='PURCHASE_CANCEL_LIMIT' && error.retryAt?{retryAt:error.retryAt}:{}),...(error.publicCode==='WITHDRAWAL_SOURCE_LIMIT'&&Number.isSafeInteger(error.maxAmountMinor)&&error.maxAmountMinor>0?{maxAmountMinor:error.maxAmountMinor}:{}) }, code);
  }
}
const api = http.createServer((req, res) => handle(req, res));
const admin = http.createServer((req, res) => handle(req, res, true));
const realtime=createRealtime({server:api,authenticate,rateLimit,onInternalEvent:event=>{if(['buyer-reminder','merchant-reminder'].includes(event.kind))buyerWorker.kick();},allowedOrigins:[process.env.PUBLIC_BASE_URL],createListener:()=>new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000,keepAlive:true,application_name:'market-realtime-listener'})});
buyerWorker.start();
payoutWorker.start();
if(process.env.REALTIME_ENABLED!=='false')realtime.start();
for (const service of [api, admin]) { service.requestTimeout = 15000; service.headersTimeout = 10000; }
api.listen(3000, process.env.LISTEN_HOST || '127.0.0.1');
admin.listen(4000, process.env.ADMIN_LISTEN_HOST || '127.0.0.1');
let stopping=false;
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{
 if(stopping)return;stopping=true;
 const deadline=setTimeout(()=>{console.error('Shutdown drain deadline exceeded');api.closeAllConnections();admin.closeAllConnections();process.exit(1);},30000);deadline.unref();
 // close() stops accepting immediately; its callback waits for active handlers.
 const drain=service=>new Promise((resolve,reject)=>service.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve()));
 const httpDrains=[drain(api),drain(admin)];
 Promise.allSettled([...httpDrains,...[realtime,buyerWorker,payoutWorker].map(worker=>Promise.resolve().then(()=>worker.stop()))]).then(async results=>{
  const failed=results.some(r=>r.status==='rejected');if(failed)console.error('Shutdown component failed');
  try{await pool.end();clearTimeout(deadline);process.exit(failed?1:0);}catch{console.error('Database shutdown failed');process.exit(1);}
 });
});
