import {randomUUID} from 'node:crypto';
import {pool,transaction} from './db.js';
import {fail,requireId,uuid} from './security.js';
import {lockOrder} from './orderAccess.js';
import {validateReview} from './reviewPolicy.js';
import {merchantRules} from './merchantRules.js';
const publicReview=r=>({id:r.id,score:r.score,text:r.text_hidden?'':r.text,date:r.public_day||new Date(+r.created_at+28800000).toISOString().slice(0,10),textHidden:!!r.text_hidden});
async function eligibility(db,user,order){
 const o=order;if(o.buyer_id!==user.id)fail('只有订单买家可以评价',403);
 const users=(await db.query('SELECT id,closed_at FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[[o.buyer_id,o.seller_id]])).rows;
 const existing=(await db.query('SELECT r.*,m.text_hidden FROM order_reviews r JOIN review_moderation m ON m.review_id=r.id WHERE order_id=$1',[o.id])).rows[0];
 const reason=users.some(u=>u.closed_at)?'关联账号已注销':existing?'此订单已评价':!(await merchantRules(db)).reviewsEnabled?'评价暂未开放':o.status!=='COMPLETED'?'仅已完成订单可以评价':o.dispute_status==='open'||o.risk_hold?'订单正在售后或风险审核中':'';
 return {canReview:!reason,reason,existingReview:existing?publicReview(existing):null,existing};
}
export async function reviewEligibility(user,orderId){
 requireId(orderId);return transaction(async db=>{const e=await eligibility(db,user,await lockOrder(db,orderId));const {existing,...view}=e;return view;});
}
export async function submitReview(user,orderId,input,requestKey){
 requireId(orderId);if(typeof requestKey!=='string'||!/^[A-Za-z0-9_-]{8,80}$/.test(requestKey))fail('缺少有效请求编号');
 const body=validateReview(input);
 return transaction(async db=>{
  const e=await eligibility(db,user,await lockOrder(db,orderId));
  if(e.existing){if(e.existing.score===body.score&&e.existing.text===body.text)return publicReview(e.existing);fail('此订单已提交不同评价，不能覆盖',409);}
  if(!e.canReview)fail(e.reason,409);
  const o=(await db.query('SELECT buyer_id,seller_id FROM orders WHERE id=$1',[orderId])).rows[0];
  const {rows}=await db.query('INSERT INTO order_reviews(id,order_id,buyer_id,seller_id,score,text) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[randomUUID(),orderId,o.buyer_id,o.seller_id,body.score,body.text]);
  return publicReview(rows[0]);
 });
}
export async function moderateReview(id,body,actor){
 requireId(id);if(typeof body.textHidden!=='boolean'||typeof body.scoreValid!=='boolean'||!/^\d{1,19}$/.test(body.expectedRevision)||typeof body.reason!=='string' || !body.reason.trim())fail('请提供审核版本和非空的核实依据');
 return transaction(async db=>{
   const r=(await db.query('SELECT * FROM order_reviews WHERE id=$1',[id])).rows[0];if(!r)fail('评价不存在',404);
   await db.query('SELECT id FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[[r.buyer_id,r.seller_id]]);
   const m=(await db.query('SELECT * FROM review_moderation WHERE review_id=$1 FOR UPDATE',[id])).rows[0];
   if(String(m.revision)!==body.expectedRevision)fail('审核结果已更新，请重新读取',409);
   await db.query("SELECT set_config('market.review_actor',$1,true)",[actor]);
   const revision=String(BigInt(m.revision)+1n);
   await db.query('INSERT INTO review_moderation_events(review_id,actor,text_hidden,score_valid,reason,revision) VALUES($1,$2,$3,$4,$5,$6)',[id,actor,body.textHidden,body.scoreValid,body.reason.trim(),revision]);
   await db.query('UPDATE review_moderation SET text_hidden=$2,score_valid=$3,revision=$4 WHERE review_id=$1',[id,body.textHidden,body.scoreValid,revision]);
   return {revision};
 });
}
export async function reviewSummaries(db,ids){
 if(!ids.length)return new Map();
 const rows=(await db.query(`SELECT seller_id,review_count::text count,review_sum::text sum,
   CASE WHEN review_count>0 THEN round(review_sum::numeric/review_count,1)::text END average
   FROM merchant_review_totals WHERE seller_id=ANY($1::uuid[])`,[ids])).rows;
 const found=new Map(rows.map(r=>[r.seller_id,{count:r.count,sum:r.sum,average:r.average}]));
 return new Map(ids.map(id=>[id,found.get(id)||{count:'0',sum:'0',average:null}]));
}
export async function reviewSummary(db,id){return (await reviewSummaries(db,[id])).get(id);}
export async function reviewPage(sellerId,{cursor,limit=20}={},db=pool){
 requireId(sellerId);let at=null,id=null;
 if(cursor){try{if(typeof cursor!=='string'||cursor.length>256)throw Error();const p=JSON.parse(Buffer.from(cursor,'base64url').toString());if(p.seller!==sellerId||!uuid(p.id)||!Number.isFinite(Date.parse(p.at)))throw Error();at=p.at;id=p.id;}catch{fail('评价分页参数无效');}}
 const rows=(await db.query(`SELECT r.id,r.score,r.text,m.text_hidden,r.created_at,
   to_char(r.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') public_day,
   to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00' cursor_at
   FROM order_reviews r JOIN review_moderation m ON m.review_id=r.id JOIN users u ON u.id=r.seller_id
   WHERE r.seller_id=$1 AND u.closed_at IS NULL AND m.score_valid AND ($2::timestamptz IS NULL OR (r.created_at,r.id)<($2::timestamptz,$3::uuid))
   ORDER BY r.created_at DESC,r.id DESC LIMIT 21`,[sellerId,at,id])).rows;
 const last=rows[19];return {items:rows.slice(0,20).map(publicReview),nextCursor:rows.length>20?Buffer.from(JSON.stringify({seller:sellerId,at:last.cursor_at,id:last.id})).toString('base64url'):null};
}
export async function adminReviews(query){
 const page=Number(query.get('page')||0);if(!Number.isSafeInteger(page)||page<0||page>10000)fail('分页参数无效');
 const direction=query.get('direction') || 'received';if(!['received','written'].includes(direction))fail('评价查看方向无效');
 let userId=(query.get('userId') || '').trim();
 if(/^U[0-9]{1,19}$/.test(userId)){
  const n=BigInt(userId.slice(1));if(n>9223372036854775807n)fail('用户编号无效');
  const user=(await pool.query('SELECT id FROM users WHERE public_no=$1',[String(n)])).rows[0];if(!user)fail('用户不存在',404);userId=user.id;
 }else if(userId)requireId(userId);
 const field=direction==='written'?'buyer_id':'seller_id';
 const rows=(await pool.query(`SELECT r.id,r.order_id,r.seller_id,r.score,r.text,r.created_at,m.text_hidden,m.score_valid,m.revision::text,
   o.public_no order_no,u.public_no seller_no,b.public_no buyer_no FROM order_reviews r JOIN review_moderation m ON m.review_id=r.id
   JOIN orders o ON o.id=r.order_id JOIN users u ON u.id=r.seller_id JOIN users b ON b.id=r.buyer_id
   ${userId?'WHERE r.'+field+'=$2':''} ORDER BY r.created_at DESC,r.id DESC LIMIT 51 OFFSET $1`,userId?[page*50,userId]:[page*50])).rows;
 return {items:rows.slice(0,50),hasMore:rows.length>50,page};
}
