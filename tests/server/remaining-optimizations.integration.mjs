import {acceptLegalFixture} from './legal-fixture.mjs';
import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
process.env.PHONE_AUTH_REQUIRED='false';
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');const seed=new pg.Pool({connectionString:process.env.DATABASE_URL});
const {pool,transaction}=await import('../../server/src/db.js');pool.on('connect',db=>{db.query('SET ROLE shop_runtime').catch(e=>console.error(e.message));});
const {adminUsers,adminGoods}=await import('../../server/src/operations.js');const {adminOrders}=await import('../../server/src/admin.js');
const {checkout,cancel}=await import('../../server/src/orders.js');const {adminSearchPlan}=await import('../../server/src/adminSearch.js');
const {createImageCleanup}=await import('../../server/src/imageCleanup.js');const {runImageMaintenance}=await import('../../server/src/imageRun.js');
after(async()=>{await pool.end();await seed.end();});
async function person(name='隔离索引检查'){const id=randomUUID();await seed.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$3,$2,now()-interval '8 days')",[id,name,id]);await seed.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);return acceptLegalFixture(pool,{id,nickname:name});}
const code=(prefix,v)=>prefix+String(v).padStart(6,'0');
test('runtime exact user/product/order searches preserve text and role filters, with usable indexes',async()=>{
 const seller=await person(),buyer=await person('特殊%_昵称'),gid=randomUUID();
 await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'商品%_索引','其他',100,2,'[]')",[gid,seller.id]);
 const id=(await checkout(buyer,{goodId:gid,expectedPriceMinor:100},randomUUID())).order.id;await cancel(buyer,id);
 const u=(await seed.query('SELECT public_no FROM users WHERE id=$1',[seller.id])).rows[0],g=(await seed.query('SELECT public_no FROM goods WHERE id=$1',[gid])).rows[0],o=(await seed.query('SELECT public_no FROM orders WHERE id=$1',[id])).rows[0];
 const q=search=>new URLSearchParams({search});
 assert.deepEqual((await adminUsers(q(code('U',u.public_no)),'isolated-index')).items.map(x=>x.userId),[seller.id]);
 assert.deepEqual((await adminUsers(q(seller.id.toUpperCase()),'isolated-index')).items.map(x=>x.userId),[seller.id]);
 assert.ok((await adminUsers(q('%_昵称'),'isolated-index')).items.some(x=>x.userId===buyer.id));
 assert.deepEqual((await adminGoods(q(code('G',g.public_no)))).items.map(x=>x.id),[gid]);
 assert.ok((await adminGoods(q(code('U',u.public_no)))).items.every(x=>x.sellerId===seller.id));
 assert.ok((await adminGoods(q('%_索引'))).items.some(x=>x.id===gid));
 assert.deepEqual((await adminOrders(q(code('MM',o.public_no)))).items.map(x=>x.id),[id]);
 assert.ok((await adminOrders(q(code('U',u.public_no)))).items.some(x=>x.id===id));
 assert.ok((await adminOrders(q('%_昵称'))).items.some(x=>x.id===id));
 assert.equal((await adminOrders(new URLSearchParams({search:code('MM',o.public_no),status:'COMPLETED'}))).items.length,0);
 await assert.rejects(adminUsers(q('U9223372036854775808'),'isolated-index'),e=>e.status===400);
 const plans=await transaction(async db=>{
  await db.query('SET LOCAL enable_seqscan=off');const output=[];
  for(const [table,alias,search,fields] of [
   ['users','u',code('U',u.public_no),{codes:{U:['u.public_no']},ids:['u.id']}],
   ['goods','g',code('G',g.public_no),{codes:{G:['g.public_no']},ids:['g.id']}],
   ['orders','o',code('MM',o.public_no),{codes:{MM:['o.public_no']},ids:['o.id']}],
   ['orders','o',code('U',u.public_no),{codes:{U:['o.buyer_id','o.seller_id']},references:{U:'users'},ids:['o.id']}],
  ]){const p=adminSearchPlan(search,fields,1);const r=await db.query('EXPLAIN (FORMAT JSON) SELECT '+alias+'.id FROM '+table+' '+alias+' WHERE '+p.sql,[p.value]);output.push(r.rows[0]['QUERY PLAN']);}
  return output;
 });
 for(const name of ['users_public_no','goods_public_no','orders_public_no'])assert.match(JSON.stringify(plans),new RegExp(name));
 assert.match(JSON.stringify(plans[3]),/BitmapOr/);assert.match(JSON.stringify(plans[3]),/Index Cond.*buyer_id/);assert.match(JSON.stringify(plans[3]),/Index Cond.*seller_id/);
 console.log('Exact-code indexability verified (forced plan only; not a production speed benchmark)');
});
test('actual SQL image drain reaches newer candidates, protects references and skips checked/fresh images',async()=>{
 const owner=await person(),db=await pool.connect(),names=Array.from({length:122},()=>randomUUID()+'.jpg');let unlinks=0;
 try{
  await db.query('CREATE TEMP TABLE images(id uuid PRIMARY KEY,user_id uuid,filename text,list_filename text,avatar_filename text,created_at timestamptz,last_cleanup_checked_at timestamptz)');
  await db.query('CREATE TEMP TABLE image_deletion_jobs(LIKE public.image_deletion_jobs INCLUDING DEFAULTS INCLUDING CONSTRAINTS)');
  await seed.query('UPDATE users SET avatar=$2 WHERE id=$1',[owner.id,'https://api.example.test/images/'+names[0]]);
  for(let i=0;i<names.length;i++)await db.query("INSERT INTO images(id,user_id,filename,created_at) VALUES($1,$2,$3,statement_timestamp()-$4*interval '1 day')",[randomUUID(),owner.id,names[i],i<120?3:0]);
  const tx=async fn=>{await db.query('BEGIN');try{const v=await fn(db);await db.query('COMMIT');return v;}catch(e){await db.query('ROLLBACK');throw e;}};
  const cleanup=createImageCleanup({pool:db,transaction:tx,directory:'/isolated-virtual-images',unlink:async()=>{unlinks++;}});
  const options={backfill:async()=>({processed:0,failed:0}),cleanup:cleanup.cleanupUnusedImages,now:()=>0};
  const first=await runImageMaintenance(options);assert.equal(first.cleanup.examined,100);
  const second=await runImageMaintenance(options);assert.equal(second.cleanup.examined,20);assert.equal(first.cleanup.protected+second.cleanup.protected,1);
  const third=await runImageMaintenance(options);assert.equal(third.cleanup.examined,0);assert.equal(unlinks,119);
  assert.equal((await db.query('SELECT count(*)::int n FROM images')).rows[0].n,3);
  await db.query("UPDATE images SET last_cleanup_checked_at=statement_timestamp()-interval '25 hours' WHERE filename=$1",[names[0]]);
  const again=await cleanup.enqueueUnusedImages();assert.equal(again.examined,1);assert.equal(again.protected,1);assert.equal(again.queued,0);
 }finally{await db.query('DROP TABLE IF EXISTS pg_temp.image_deletion_jobs');await db.query('DROP TABLE IF EXISTS pg_temp.images');db.release();}
});
