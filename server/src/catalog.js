import {currentLegal,requireCurrentLegal,recordPurpose} from './legal.js';
import {catalogPaging,catalogCursor} from './catalogPaging.js';
import { displayCode } from './workspace.js';
import { requireVerifiedPhone } from './phone.js';
import { randomUUID } from 'node:crypto';
import { pool, transaction } from './db.js';
import { fail, requireId, requireProfile, idempotent } from './security.js';
import { minor } from './money.js';
import { loadImageViews,imageFilename } from './imageViews.js';
import { assertAccountAllowed } from './operations.js';
import {lockMerchantQuota,assertListingCapacity} from './merchantQuota.js';
import {merchantRules} from './merchantRules.js';
import {rankingVersion} from './merchantRanking.js';
import {reviewSummaries} from './reviews.js';
import {businessSummary} from './businessMetrics.js';
import {cachedPopularSearches} from './popularSearches.js';
import {payoutActions} from './payoutPolicy.js';

export const profileView = (u) => ({ userId: u.id,userCode:displayCode('U',u.public_no), nickname: u.nickname || '', avatarUrl: u.avatar || '/static/avatar1.png', renameCount: u.rename_count,phoneBound:!!u.phone_verified_at,phoneMasked:u.phone_masked || '',phoneRequired:process.env.PHONE_AUTH_REQUIRED==='true',legalAccepted:currentLegal(u),serviceVersion:u.service_version,privacyVersion:u.privacy_version,publicProfileApproved:!!u.public_profile_at });
export const time = (v) => v ? new Date(v).getTime() : undefined;
export const timeText = (v) => new Date(v).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 16);
export async function merchantReputations(db,sellers){
 const reviews=await reviewSummaries(db,sellers),stats=await businessSummary(db,sellers);
 return new Map(sellers.map(id=>{const r=reviews.get(id),b=stats.get(id);return [id,{averageScore:r.average,reviewCount:r.count,statsReady:b.ready,
   shipping30Count:b.shipping30Count,averageShipMs:b.ready&&BigInt(b.shipping30Count)>0n?String(BigInt(b.shipping30Ms)/BigInt(b.shipping30Count)):null}];}));
}
export function goodView(g,views=null) {
  return { id: g.id,goodCode:displayCode('G',g.public_no), name: g.name, category: g.category, priceMinor: Number(g.price), price: Number(g.price) / 100,
    sellerId: g.seller_id, seller: g.nickname, sellerAvatar: g.avatar || '/static/avatar1.png', images: g.images, image: g.images[0],listImage:views?.get(g.images[0])?.listUrl || g.images[0],sellerAvatarThumb:views?.get(g.avatar)?.avatarUrl || g.avatar || '/static/avatar1.png',
    desc: g.description, stock: g.stock, listingStatus: g.status, offShelfReason:g.off_shelf_reason || '', tags: [g.category], color: '#d3d9ca',
    revision: String(g.revision), createdAt: time(g.created_at), createdAtText: timeText(g.created_at), stockLabel: `剩余 ${g.stock} 件`,
    statusLabel: g.status === 'on-sale' ? '在售' : '已下架', actionLabel: g.status === 'on-sale' ? '下架' : '重新上架' };
}
export function orderView(o, userId, views=null) {
  const role = o.buyer_id === userId ? 'buyer' : 'seller';
  const snapshot={...o.snapshot};
  if(o.buyer_closed_at)snapshot.buyerName='已注销用户';
  if(o.seller_closed_at){snapshot.seller='已注销用户';snapshot.title='历史商品（卖家已注销）';snapshot.image='';}
  const counterpartyClosed=!!(role==='buyer'?o.seller_closed_at:o.buyer_closed_at);
  const name=role==='buyer'?snapshot.seller:snapshot.buyerName;
  return { ...snapshot,listImage:views?.get(snapshot.image)?.listUrl || snapshot.image,counterpartyClosed, id: o.id,orderCode:displayCode('MM',o.public_no), goodId: o.good_id, buyerId: o.buyer_id, sellerId: o.seller_id, status: o.status,
    priceMinor: Number(o.price), price: Number(o.price) / 100, tracking:counterpartyClosed?'':o.tracking, createdAt: time(o.created_at),
    viewerRole: role, counterpartyName: name, counterpartyLabel: `${role === 'buyer' ? '卖家' : '买家'} · ${name}`,
    wechatPayableMinor:Number(o.payment_wechat || 0),paymentOffsetChoice:o.payment_offset_choice || '',wechatPaidMinor:o.paid_at?Number(o.payment_wechat || 0):0,consumptionPaidMinor: Math.max(0,Number(o.payment_spendable || 0)-(o.paid_at?Number(o.payment_wechat || 0):0)), withdrawablePaidMinor: Number(o.payment_withdrawable || 0),
    paymentExpiresAt: time(o.payment_expires_at), shipDueAt: time(o.ship_due_at), refundEligibleAt: time(o.refund_eligible_at),
    disputeRevision:o.dispute_revision,refundStage:o.refund_stage || 'none',refundResponseDueAt:time(o.refund_response_due_at),refundSellerDecision:o.refund_seller_decision || '',refundSellerReason:counterpartyClosed?'':o.refund_seller_reason || '',
    receiptDueAt: time(o.receipt_due_at), disputeStatus: o.dispute_status || 'none', disputeReason:counterpartyClosed?'关联用户已注销，历史售后记录由后台保留':o.dispute_reason || '',
    disputeFromStatus:o.dispute_from_status || '',paymentChoice:o.payment_choice || '',paymentChannel:o.payment_channel || 'POINTS',riskHold:Boolean(o.risk_hold) };
}
export const withdrawalView = (w) => ({ id: w.id,withdrawalCode:displayCode('W',w.public_no), amountMinor: Number(w.amount), feeMinor: Number(w.fee), netMinor: Number(w.net),
  feeBps:w.fee_bps ?? 1500,payoutChannel:w.payout_channel||'manual',payoutRevision:String(w.payout_revision||1),payoutActions:payoutActions({channel:w.payout_channel,status:w.status}),
  status: w.status, createdAt: time(w.created_at), createdAtText: timeText(w.created_at),
  settledAtText: w.settled_at ? timeText(w.settled_at) : '', payoutReference: w.payout_reference || '', note: w.note });

export async function saveProfile(user, body) {
  requireCurrentLegal(user);
  const publicProfile=body.publicProfile===true;
  const nickname = publicProfile?body.nickname:'用户'+String(user.public_no).slice(-8);
  if (typeof nickname !== 'string' || !/^[\u3400-\u9fff\uf900-\ufaffA-Za-z0-9]{1,10}$/.test(nickname)) fail('昵称限 10 字内汉字、字母或数字');
  return transaction(async (db) => {
    const { rows } = await db.query('SELECT * FROM users WHERE id=$1 FOR NO KEY UPDATE', [user.id]);
    const current = rows[0];if(current.closed_at)fail('该账号已注销',403);
    requireCurrentLegal({...current,support_only:user.support_only});
    const defaultNickname='用户'+String(current.public_no).slice(-8);
    const storedNickname=publicProfile?nickname:(current.nickname||defaultNickname);
    const rename = publicProfile&&current.nickname&&current.nickname!==defaultNickname&&current.nickname!==storedNickname;
    if (rename&&current.rename_count >= 1) fail('昵称只能修改一次', 409);
    const avatar = publicProfile?(body.avatarUrl || '/static/avatar1.png'):(current.avatar||'/static/avatar1.png');
    if (avatar !== current.avatar&&avatar!=='/static/avatar1.png') await validateImages(db, user.id, [avatar]);
    if (!avatar) fail('请先选择微信头像');
    await db.query('UPDATE users SET nickname=$2,avatar=$3,rename_count=least(1,rename_count+$4),public_profile_at=CASE WHEN $5 THEN clock_timestamp() ELSE NULL END WHERE id=$1', [user.id, storedNickname, avatar, rename ? 1 : 0,publicProfile]);
    await recordPurpose(db,user.id,'public_profile',publicProfile,'profile');
    return true;
  });
}
export async function validateImages(db, userId, images) {
  if (!Array.isArray(images) || images.length !== 1 || images.some((v) => typeof v !== 'string')) fail('每个商品只能使用一张已上传图片');
  const prefix = `${process.env.PUBLIC_BASE_URL}/images/`;
  const names = images.map((v) => v.startsWith(prefix) ? v.slice(prefix.length) : '');
  if (names.some((v) => !/^[a-f0-9-]{36}\.jpg$/.test(v))) fail('图片地址无效');
  const { rows } = await db.query('SELECT filename,bytes FROM images WHERE user_id=$1 AND filename=ANY($2::text[])', [userId, names]);
  if (new Set(names).size !== rows.length) fail('只能使用自己上传的图片', 403);
  if(rows.some(row=>Number(row.bytes)>=50000))fail('此图片为旧规格，请重新上传小于50KB的图片',409);
}
export async function listing(user, body, id, key) {
  requireCurrentLegal(user);
  requireProfile(user);
  await requireVerifiedPhone(user);
  if (id) requireId(id);
  const revision = body.revision;
  if (id && (typeof revision !== 'string' || !/^\d{1,19}$/.test(revision))) fail('请重新打开商品编辑页面');
  const { name, category, priceMinor, stock, images } = body;
  if (typeof name !== 'string' || !name.trim() || name.length > 60) fail('商品名称限 1–60 字');
  if (!['怪物', '其他'].includes(category)) fail('分类无效');
  minor(priceMinor);
  if (!Number.isInteger(stock) || stock < 0 || stock > 99) fail('库存须为 0–99');
  const desc = body.desc || '';
  if (typeof desc !== 'string' || desc.length > 2000) fail('商品说明最多 2000 字');
  return transaction((db) => idempotent(db, user, id ? `listing-edit:${id}` : 'listing-create', key,
    { name, category, priceMinor, stock, images, desc, ...(id ? { revision } : {}) }, async () => {
      await lockMerchantQuota(db,user.id);
      if(id)await db.query('SELECT id FROM goods WHERE id=$1 FOR UPDATE',[id]);
      const account=(await db.query('SELECT * FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id])).rows[0];requireCurrentLegal({...account,support_only:user.support_only});
      await assertAccountAllowed(db,user.id,'listing');
      await validateImages(db, user.id, images);
      const current=id?(await db.query('SELECT status,off_shelf_reason,owner_hidden_at FROM goods WHERE id=$1 AND seller_id=$2',[id,user.id])).rows[0]:null;
      if(current?.owner_hidden_at)fail('商品已删除，不能编辑或重新上架',409);
      const nextStatus=current?.off_shelf_reason==='out-of-stock'&&stock>0?'on-sale':current?.status||'on-sale';
      await assertListingCapacity(db,user.id,{goodId:id,nextStatus,nextStock:stock});
      if (id) {
        await db.query('SELECT id FROM goods WHERE id=$1 FOR UPDATE',[id]);
        const active=await db.query("SELECT 1 FROM orders WHERE good_id=$1 AND status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING') LIMIT 1",[id]);
        if (active.rows.length) fail('此商品有未结束订单，暂不能编辑，请先完成订单',409);
        const updated = await db.query('UPDATE goods SET name=$3,category=$4,price=$5,stock=$6,description=$7,images=$8,updated_at=now() WHERE id=$1 AND seller_id=$2 AND revision::text=$9 RETURNING id', [id, user.id, name.trim(), category, priceMinor, stock, desc, JSON.stringify(images), revision]);
        if (!updated.rowCount) fail('商品已发生交易或更新，请重新打开编辑页面后修改', 409);
      } else {
        id = randomUUID();
        await db.query('INSERT INTO goods(id,seller_id,name,category,price,stock,description,images) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, user.id, name.trim(), category, priceMinor, stock, desc, JSON.stringify(images)]);
      }
      return { id };
    }));
}
export async function status(user, id, value) {
  requireId(id);
  if((await pool.query('SELECT closed_at FROM users WHERE id=$1',[user.id])).rows[0]?.closed_at)fail('该账号已注销',403);
  if(value==='on-sale')await requireVerifiedPhone(user);
  if (!['on-sale', 'off-shelf'].includes(value)) fail('上架状态无效');
  return transaction(async db=>{
    await lockMerchantQuota(db,user.id);
    const good=(await db.query('SELECT * FROM goods WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!good || good.seller_id!==user.id)fail('无权操作商品',403);
    if(good.owner_hidden_at)fail('该商品已从发布记录删除',409);
    if(good.off_shelf_reason==='admin-review')fail('商品已由管理员下架，请联系管理员处理',403);
    if(value==='on-sale'){const account=(await db.query('SELECT * FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id])).rows[0];requireCurrentLegal({...account,support_only:user.support_only});}
    if(value==='on-sale')await assertAccountAllowed(db,user.id,'listing');
    if(value==='on-sale' && good.stock<=0)fail('库存不足，不能上架',409);
    if(value==='on-sale' && good.stock>99)fail('退款退回的库存超过单条99件，请先编辑核对库存，分条发布后再上架',409);
    if(value==='on-sale'){
      const names=good.images.map(url=>imageFilename(url)).filter(Boolean);
      if(names.length&&(await db.query('SELECT 1 FROM images WHERE filename=ANY($1::text[]) AND bytes>=50000 LIMIT 1',[names])).rowCount)fail('此商品使用旧图，请重新上传小于50KB的图片后上架',409);
    }
    await assertListingCapacity(db,user.id,{goodId:id,nextStatus:value,nextStock:good.stock});
    await db.query("UPDATE goods SET status=$3,off_shelf_reason=CASE WHEN $3='off-shelf' THEN 'manual' ELSE '' END,updated_at=now() WHERE id=$1 AND seller_id=$2",[id,user.id,value]);return true;
  });
}

export async function catalog(user, query) {
  const q = String(query.get('q') || '').trim().slice(0, 60);
  const category=query.get('category') || '';if(category && !['怪物','其他'].includes(category))fail('分类无效');
  const mine = query.get('mine') === '1';
  if(mine&&!user?.id)fail('请先登录查看自己的商品',401);
  const requestedSort=query.get('sort')||'performance';if(!['performance','latest'].includes(requestedSort))fail('目录排序参数无效');
  const config=await merchantRules(pool),current=config.rankingEnabled?await rankingVersion(pool):null;
  const effectiveSort=mine||requestedSort==='latest'||!current?'latest':'performance';
  if(query.has('cursor')&&effectiveSort==='latest'&&requestedSort==='performance'){
    let decoded;try{decoded=JSON.parse(Buffer.from(query.get('cursor'),'base64url').toString());}catch{}
    if(decoded?.v===2)throw Object.assign(Error('推荐榜单已切换，请刷新列表'),{status:409,publicCode:'CATALOG_VERSION_EXPIRED'});
  }
  const {limit,page,compact,at,id,scope,generation,score}=catalogPaging(query,{effectiveSort});
  const version=effectiveSort==='performance'?(generation?await rankingVersion(pool,{generation}):current):null;
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const { rows } = await pool.query(`WITH candidates AS (SELECT g.*,CASE WHEN u.public_profile_at IS NOT NULL THEN u.nickname ELSE '藏家'||u.public_no::text END nickname,CASE WHEN u.public_profile_at IS NOT NULL THEN u.avatar ELSE '' END avatar,
    CASE WHEN EXISTS(SELECT 1 FROM account_restrictions WHERE user_id=g.seller_id AND active AND scope IN ('listing','trading'))
      OR EXISTS(SELECT 1 FROM orders WHERE seller_id=g.seller_id AND risk_hold) THEN 0 ELSE coalesce(r.score,7150) END rank_score
    FROM goods g JOIN users u ON u.id=g.seller_id LEFT JOIN merchant_rank_entries r ON r.seller_id=g.seller_id AND r.generation=$9
    WHERE u.closed_at IS NULL AND ($1::boolean AND g.seller_id=$2 OR NOT $1::boolean AND g.status='on-sale' AND g.stock>0)
    AND ($5='' OR g.category=$5)
    AND NOT EXISTS(SELECT 1 FROM unnest($3::text[]) AS terms(term) WHERE strpos(lower(g.name||' '||g.category||' '||g.description||' '||CASE WHEN u.public_profile_at IS NOT NULL THEN coalesce(u.nickname,'') ELSE '藏家'||u.public_no::text END),term)=0))
    SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00' cursor_at FROM candidates
    WHERE $7::timestamptz IS NULL OR ($9::bigint IS NULL AND (created_at,id)<($7::timestamptz,$8::uuid))
      OR ($9::bigint IS NOT NULL AND (rank_score,created_at,id)<($10::integer,$7::timestamptz,$8::uuid))
    ORDER BY CASE WHEN $9::bigint IS NOT NULL THEN rank_score ELSE 0 END DESC,created_at DESC,id DESC LIMIT $6 OFFSET $4`, [mine,user?.id||null,tokens,at?0:page*limit,category,limit,at,id,version?.id||null,score]);
  if (q&&currentLegal(user)) await pool.query('INSERT INTO searches(user_id,term) VALUES($1,$2) ON CONFLICT DO NOTHING', [user.id, q.toLowerCase()]);
  const sellers=[...new Set(rows.map(g=>g.seller_id))],reputations=await merchantReputations(pool,sellers);
  const views=await loadImageViews(pool,rows.flatMap(g=>[g.images[0],g.avatar]));return rows.map(g=>{
    const reputation=reputations.get(g.seller_id);
    const cursor=catalogCursor({...g,rank_generation:version?.id},scope);
    const view={...goodView(g,views),...reputation};if(!compact)return {...view,catalogCursor:cursor,catalogSort:effectiveSort,rankingAsOf:version?.asOf||null};
    const keys=['id','goodCode','name','category','priceMinor','price','sellerId','seller','sellerAvatar','sellerAvatarThumb','listImage','image','stock','stockLabel','color','createdAt','createdAtText','revision','listingStatus'];
    return {...Object.fromEntries(keys.map(key=>[key,view[key]])),...reputation,catalogCursor:cursor,catalogSort:effectiveSort,rankingAsOf:version?.asOf||null};
  });
}

export const popularSearches=cachedPopularSearches;
