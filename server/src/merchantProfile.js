import {transaction} from './db.js';
import {fail,requireId,uuid} from './security.js';
import {businessSummary} from './businessMetrics.js';
import {reviewSummary,reviewPage} from './reviews.js';
import {loadImageViews} from './imageViews.js';
import {goodView} from './catalog.js';
async function visibleMerchant(db,id){
 const u=(await db.query("SELECT id,CASE WHEN public_profile_at IS NOT NULL THEN nickname ELSE '藏家'||public_no::text END nickname,CASE WHEN public_profile_at IS NOT NULL THEN avatar ELSE '' END avatar FROM users WHERE id=$1 AND closed_at IS NULL",[id])).rows[0];
 if(!u)fail('该商家暂不可查看',404);return u;
}
export async function merchantProfile(user,sellerId){
 requireId(sellerId);return transaction(async db=>{
  const u=await visibleMerchant(db,sellerId),stats=(await businessSummary(db,[sellerId])).get(sellerId),reviews=await reviewSummary(db,sellerId);
  const p=(await db.query('SELECT level FROM merchant_permissions WHERE user_id=$1',[sellerId])).rows[0];
  const views=await loadImageViews(db,[u.avatar]);
  return {id:u.id,name:u.nickname||'藏家',avatarThumb:views.get(u.avatar)?.avatarUrl||u.avatar||'/static/avatar1.png',level:p?.level||'initial',reviewCount:reviews.count,averageScore:reviews.average,shipping30Count:stats.shipping30Count,
   averageShipMs:stats.ready&&BigInt(stats.shipping30Count)>0n?String(BigInt(stats.shipping30Ms)/BigInt(stats.shipping30Count)):null,statsReady:stats.ready,updatedAt:new Date().toISOString()};
 },true);
}
export async function merchantReviews(sellerId,query){requireId(sellerId);return transaction(async db=>{await visibleMerchant(db,sellerId);return reviewPage(sellerId,{cursor:query.get('cursor')},db);},true);}
export async function merchantGoods(sellerId,query){
 requireId(sellerId);let at=null,id=null;const cursor=query.get('cursor');
 if(cursor){try{if(cursor.length>256)throw Error();const c=JSON.parse(Buffer.from(cursor,'base64url').toString());if(c.seller!==sellerId||!uuid(c.id)||!Number.isFinite(Date.parse(c.at)))throw Error();at=c.at;id=c.id;}catch{fail('商家商品分页参数无效');}}
 return transaction(async db=>{
  const u=await visibleMerchant(db,sellerId);
  const rows=(await db.query(`SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00' cursor_at FROM goods WHERE seller_id=$1 AND status='on-sale' AND stock>0
   AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid)) ORDER BY created_at DESC,id DESC LIMIT 21`,[sellerId,at,id])).rows;
  const views=await loadImageViews(db,rows.flatMap(r=>r.images));
  const last=rows[19];return {items:rows.slice(0,20).map(r=>goodView({...r,nickname:u.nickname,avatar:u.avatar},views)),nextCursor:rows.length>20?Buffer.from(JSON.stringify({seller:sellerId,at:last.cursor_at,id:last.id})).toString('base64url'):null};
 },true);
}
