import {acceptLegalFixture} from './legal-fixture.mjs';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
process.env.CONSUMPTION_POINTS_ENABLED='true';process.env.PHONE_AUTH_REQUIRED='false';
const {pool,transaction}=await import('../../server/src/db.js');
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
const {entry,lockWallets}=await import('../../server/src/money.js');
const {checkout,pay,ship,receipt,processDueOrders}=await import('../../server/src/orders.js');
const {adminRefundReview,initiateAdminRefund}=await import('../../server/src/adminFunds.js');
const {submitReview,reviewSummary,reviewPage,moderateReview,reviewEligibility}=await import('../../server/src/reviews.js');
const {closureReview,closeAccount}=await import('../../server/src/closureReview.js');
pool.options.onConnect=async db=>{await db.query('SET ROLE shop_runtime');};
const original=(await pool.query('SELECT reviews_enabled FROM merchant_rules WHERE id=1')).rows[0];
after(async()=>{await pool.query('UPDATE merchant_rules SET reviews_enabled=$1 WHERE id=1',[original.reviews_enabled]);await pool.end();await seed.end();});
async function fixture(){
 const b={id:randomUUID(),nickname:'评价买家'},s={id:randomUUID(),nickname:'评价卖家'},g=randomUUID();
 for(const u of [b,s]){await pool.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1::uuid,$1::text,$2,now()-interval '8 days')",[u.id,u.nickname]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);await acceptLegalFixture(pool,u);}
 const db=await seed.connect();try{await db.query('BEGIN');await lockWallets(db,[b.id]);await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,external_reference,verified_by,evidence_reference) VALUES($1,$2,'review-test-seed',$2,100,$3,'isolated-test','fixture')",[randomUUID(),b.id,'review:'+b.id]);await entry(db,b.id,'review-test-seed',b.id,[100,0,0,0]);await db.query('COMMIT');}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'评价测试','其他',100,1,'[]')",[g,s.id]);
 const o=(await checkout(b,{goodId:g,expectedPriceMinor:100},randomUUID())).order.id;
 await pay(b,o,{paymentChoice:'CONSUMPTION'});await ship(s,o,{});await receipt(b,o);return {b,s,o};
}
test('zero-score review is idempotent, immutable and anonymous; moderation preserves hidden genuine score',async()=>{
 await pool.query('UPDATE merchant_rules SET reviews_enabled=true WHERE id=1');const {b,s,o}=await fixture();
 const [a,c]=await Promise.all([submitReview(b,o,{score:0,text:'😀'.repeat(50)},randomUUID()),submitReview(b,o,{score:0,text:'😀'.repeat(50)},randomUUID())]);assert.equal(a.id,c.id);
 await assert.rejects(submitReview(b,o,{score:5,text:'不同'},randomUUID()),e=>e.status===409);
 await assert.rejects(submitReview(s,o,{score:5,text:''},randomUUID()),e=>e.status===403);
 assert.deepEqual(await reviewSummary(pool,s.id),{count:'1',sum:'0',average:'0.0'});
 const page=await reviewPage(s.id);assert.deepEqual(Object.keys(page.items[0]).sort(),['date','id','score','text','textHidden']);assert.match(page.items[0].date,/^\d{4}-\d{2}-\d{2}$/);
 await assert.rejects(pool.query('UPDATE order_reviews SET score=5 WHERE id=$1',[a.id]));
 await moderateReview(a.id,{expectedRevision:'0',textHidden:true,scoreValid:true,reason:'核实正文不宜公开'},'isolated-review');
 assert.equal((await reviewSummary(pool,s.id)).count,'1');assert.equal((await reviewPage(s.id)).items[0].text,'');
 await moderateReview(a.id,{expectedRevision:'1',textHidden:true,scoreValid:false,reason:'核实本笔交易无效'},'isolated-review');
 assert.equal((await reviewSummary(pool,s.id)).average,null);
 await assert.rejects(moderateReview(a.id,{expectedRevision:'1',textHidden:false,scoreValid:true,reason:'旧版审核应被拒绝'},'isolated-review'),e=>e.status===409);
 await moderateReview(a.id,{expectedRevision:'2',textHidden:true,scoreValid:true,reason:'复核交易评分有效'},'isolated-review');
 await moderateReview(a.id,{expectedRevision:'3',textHidden:true,scoreValid:true,reason:'重复有效状态不累加'},'isolated-review');assert.equal((await reviewSummary(pool,s.id)).count,'1');
});
test('admin can browse all received or written reviews including hidden invalid zero-score records',async()=>{
 const {adminReviews}=await import('../../server/src/reviews.js');
 const a=await fixture(),b=await fixture();const first=await submitReview(a.b,a.o,{score:0,text:'后台保留完整评价'},randomUUID());
 await submitReview(b.b,b.o,{score:5,text:'其他用户评价'},randomUUID());
 await moderateReview(first.id,{expectedRevision:'0',textHidden:true,scoreValid:false,reason:'隔离核查无效仍保留记录'},'isolated-review');
 for(const [id,direction] of [[a.b.id,'written'],[a.s.id,'received']]){
  const result=await adminReviews(new URLSearchParams({userId:id,direction}));assert.equal(result.items.length,1);assert.equal(result.items[0].id,first.id);assert.equal(result.items[0].score,0);assert.equal(result.items[0].text,'后台保留完整评价');assert.equal(result.items[0].score_valid,false);
 }
 const {adminUsers}=await import('../../server/src/operations.js');const listed=(await adminUsers(new URLSearchParams({search:a.s.id}),'isolated-admin')).items[0];assert.equal(listed.merchant.reviewCount,'0');assert.equal(listed.merchant.averageScore,null);assert.ok(listed.merchant.shipping30Count!==undefined);
 assert.equal((await adminReviews(new URLSearchParams({userId:a.b.id,direction:'received'}))).items.length,0);
 const n=(await pool.query('SELECT public_no FROM users WHERE id=$1',[a.s.id])).rows[0].public_no;
 assert.equal((await adminReviews(new URLSearchParams({userId:'U'+n,direction:'received'}))).items[0].id,first.id);
 await assert.rejects(adminReviews(new URLSearchParams({userId:'bad'})));
 await assert.rejects(adminReviews(new URLSearchParams({direction:'unknown'})));
});

test('new reviews reject unresolved risks',async()=>{
 const {b,s,o}=await fixture();await pool.query('UPDATE orders SET risk_hold=true WHERE id=$1',[o]);
 await assert.rejects(submitReview(b,o,{score:5},randomUUID()),e=>e.status===409);
 await pool.query('UPDATE orders SET risk_hold=false WHERE id=$1',[o]);
 assert.equal((await reviewEligibility(b,o)).canReview,true);
});
test('buyer closure retains anonymous existing review and prevents a new review; closure races cannot bypass eligibility',async()=>{
 const first=await fixture();await submitReview(first.b,first.o,{score:4,text:'匿名记录保留'},randomUUID());
 const close=async b=>{const v=await closureReview(b.id);return closeAccount(b.id,{identityVerified:true,reason:'本人核验后注销测试',expectedUserCode:v.userCode,expectedAccountVersion:v.accountVersion},'isolated-closure');};
 await close(first.b);assert.equal((await reviewEligibility(first.b,first.o)).canReview,false);
 assert.equal((await reviewPage(first.s.id)).items[0].score,4);
 const second=await fixture();const results=await Promise.allSettled([submitReview(second.b,second.o,{score:0,text:''},randomUUID()),close(second.b)]);
 assert.equal(results[1].status,'fulfilled');if(results[0].status==='rejected')assert.equal(results[0].reason.status,409);
 assert.equal((await reviewEligibility(second.b,second.o)).canReview,false);
});
test('projection reconciliation cannot resurrect a score invalidated by concurrent moderation',async()=>{
 const {b,s,o}=await fixture(),r=await submitReview(b,o,{score:5,text:'审核并发测试'},randomUUID());
 const db=await pool.connect();await db.query('BEGIN');
 try{
  await db.query("SELECT set_config('market.review_actor','isolated-race',true)");
  await db.query('SELECT seller_id FROM merchant_review_totals WHERE seller_id=$1 FOR UPDATE',[s.id]);
  await db.query("INSERT INTO review_moderation_events(review_id,actor,text_hidden,score_valid,reason,revision) VALUES($1,'isolated-race',false,false,'核实交易评分无效',1)",[r.id]);
  await db.query('UPDATE review_moderation SET score_valid=false,revision=1 WHERE review_id=$1',[r.id]);
  const audit=pool.query('SELECT apply_review_score($1)',[r.id]).then(value=>({value}),error=>({error}));
  await new Promise(resolve=>setTimeout(resolve,80));await db.query('COMMIT');
  const result=await audit;if(result.error)throw result.error;
  assert.equal((await reviewSummary(pool,s.id)).count,'0');
  assert.equal((await pool.query('SELECT included FROM review_score_projection WHERE review_id=$1',[r.id])).rows[0].included,false);
 }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
});
test('completed-sale refund keeps genuine review and cannot fail when seller replenished stock to 99',async()=>{
 const {b,s,o}=await fixture();await submitReview(b,o,{score:0,text:'退款不删除真实评价'},randomUUID());
 await pool.query('UPDATE goods SET stock=99 WHERE id=(SELECT good_id FROM orders WHERE id=$1)',[o]);
 const v=await adminRefundReview(o);assert.equal(v.canRefund,true);
 await initiateAdminRefund(o,{expectedOrderCode:v.orderCode,expectedStatus:v.status,disputeRevision:v.revision,reason:'隔离核验完成后原路退款'},'isolated-refund-stock');
 await processDueOrders();
 const row=(await pool.query('SELECT o.status,g.stock,g.status listing_status FROM orders o JOIN goods g ON g.id=o.good_id WHERE o.id=$1',[o])).rows[0];
 assert.equal(row.status,'REFUNDED');assert.equal(row.stock,100);assert.equal(row.listing_status,'off-shelf');assert.equal((await reviewSummary(pool,s.id)).average,'0.0');
});
