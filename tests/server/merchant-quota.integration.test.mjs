import {acceptLegalFixture} from './legal-fixture.mjs';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated test database');
process.env.PHONE_AUTH_REQUIRED='false';
const {pool,transaction}=await import('../../server/src/db.js');
const {lockMerchantQuota,assertListingCapacity,quotaSummary,returnListingStock,saveMerchantPermission}=await import('../../server/src/merchantQuota.js');
const {checkout,cancel,pay}=await import('../../server/src/orders.js');
const original=(await pool.query('SELECT * FROM merchant_rules WHERE id=1')).rows[0];
after(async()=>{try{await pool.query('UPDATE merchant_rules SET quota_enabled=$1,initial_limit=$2 WHERE id=1',[original.quota_enabled,original.initial_limit]);}finally{await pool.end();}});
async function person(){const u={id:randomUUID(),nickname:'额度测试'};await pool.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1::uuid,$1::text,$2,now()-interval '8 days')",[u.id,u.nickname]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);return acceptLegalFixture(pool,u);}
async function insert(db,s,stock=1){const id=randomUUID();await db.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'额度测试','其他',100,$3,'[]')",[id,s.id,stock]);return id;}
async function add(s,stock=1){return transaction(async db=>{await lockMerchantQuota(db,s.id);await assertListingCapacity(db,s.id,{nextStatus:'on-sale',nextStock:stock});return insert(db,s,stock);});}
test('two concurrent new slots cannot exceed five; many units consume a single slot',async()=>{
 await pool.query('UPDATE merchant_rules SET quota_enabled=true,initial_limit=5 WHERE id=1');
 const s=await person();for(let i=0;i<4;i++)await add(s,99);
 const results=await Promise.allSettled([add(s),add(s)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await quotaSummary(pool,s.id)).active,5);
 await assert.rejects(insert(pool,s),e=>e.code==='23514');
});
test('unpaid cancellation succeeds after the freed slot has been reused; inventory is kept off shelf',async()=>{
 const s=await person(),b=await person();for(let i=0;i<4;i++)await add(s);
 const g=await add(s);const id=(await checkout(b,{goodId:g,expectedPriceMinor:100},randomUUID())).order.id;
 await add(s);assert.equal((await quotaSummary(pool,s.id)).active,5);
 await cancel(b,id);
 const good=(await pool.query('SELECT * FROM goods WHERE id=$1',[g])).rows[0];
 assert.equal(good.stock,1);assert.equal(good.status,'off-shelf');assert.equal(good.off_shelf_reason,'quota-review');
 assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'CANCELLED');
 assert.equal((await quotaSummary(pool,s.id)).active,5);
});
test('quota reduction preserves existing listings; zero prohibits new ones and permission CAS rejects stale writes',async()=>{
 const s=await person();const ids=[];for(let i=0;i<5;i++)ids.push(await add(s));
 await saveMerchantPermission(s.id,{expectedRevision:'0',level:'initial',limit:0,reason:'隔离测试禁发布'},'isolated-test');
 assert.equal((await quotaSummary(pool,s.id)).active,5);
 await assert.rejects(add(s),e=>e.status===409);
 await assert.rejects(saveMerchantPermission(s.id,{expectedRevision:'0',level:'initial',limit:6,reason:'陈旧版本应拒绝'},'isolated-test'),e=>e.status===409);
 await transaction(async db=>{await lockMerchantQuota(db,s.id);await assertListingCapacity(db,s.id,{goodId:ids[0],nextStatus:'on-sale',nextStock:1});});
 await assert.rejects(saveMerchantPermission(s.id,{expectedRevision:'1',level:'intermediate',limit:20,reason:'未达门槛不能升级'},'isolated-test'),e=>e.status===409);
});
test('returned out-of-stock listing can reopen when capacity exists; unrelated manual unshelf is retained',async()=>{
 const s=await person(),g=await add(s);
 await pool.query('UPDATE goods SET stock=0 WHERE id=$1',[g]);
 await transaction(async db=>{await lockMerchantQuota(db,s.id);await returnListingStock(db,g);});
 assert.equal((await pool.query('SELECT status FROM goods WHERE id=$1',[g])).rows[0].status,'on-sale');
 await pool.query("UPDATE goods SET status='off-shelf',off_shelf_reason='admin-review' WHERE id=$1",[g]);
 await transaction(async db=>{await lockMerchantQuota(db,s.id);await returnListingStock(db,g);});
 assert.equal((await pool.query('SELECT off_shelf_reason FROM goods WHERE id=$1',[g])).rows[0].off_shelf_reason,'admin-review');
});
test('expired points payment takes the outer quota lock before returning inventory',async()=>{
 process.env.CONSUMPTION_POINTS_ENABLED='true';
 const s=await person(),b=await person();for(let i=0;i<4;i++)await add(s);
 const g=await add(s),id=(await checkout(b,{goodId:g,expectedPriceMinor:100},randomUUID())).order.id;
 await pool.query("UPDATE orders SET payment_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[id]);
 const holder=await pool.connect();await holder.query('BEGIN');await lockMerchantQuota(holder,s.id);
 let finished=false;const result=pay(b,id,{paymentChoice:'CONSUMPTION'}).then(value=>({value}),error=>({error})).finally(()=>{finished=true;});
 try{await new Promise(resolve=>setTimeout(resolve,80));assert.equal(finished,false,'expiry must wait for the outer merchant lock');}
 finally{await holder.query('COMMIT');holder.release();}
 const out=await result;if(out.error)throw out.error;assert.equal(out.value.reason,'expired');
 assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[id])).rows[0].status,'CANCELLED');
});
