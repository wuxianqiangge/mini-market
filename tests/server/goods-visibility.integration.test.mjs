import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool,transaction}=await import('../../server/src/db.js');
const {hash}=await import('../../server/src/security.js');
const {acceptLegalFixture}=await import('./legal-fixture.mjs');
const previous=(await pool.query("SELECT * FROM site_settings WHERE key='goods_visibility'")).rows[0];
await pool.query("DELETE FROM site_settings WHERE key='goods_visibility'");
async function account(){const id=randomUUID(),token=randomBytes(32).toString('hex');await pool.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$2,'展示测试',now()-interval '60 days')",[id,id]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);await transaction(db=>acceptLegalFixture(db,{id}));await pool.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[hash(token),id]);return {id,headers:{Authorization:'Bearer '+token}};}
const buyer=await account(),seller=await account(),good=randomUUID(),commission=randomUUID(),adminToken=randomBytes(32).toString('hex');
await pool.query("INSERT INTO commissions(id,owner_id,type,title,description,expires_at,moderation) VALUES($1,$2,'other','隐藏悬赏测试','站内游戏协助',now()+interval '1 day','visible')",[commission,buyer.id]);
await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'临时隐藏测试','其他',100,2,'[]')",[good,seller.id]);
const entry=new URL('../../server/src/server.js',import.meta.url).href;
const child=spawn(process.execPath,['--input-type=module','-e',`import http from 'node:http';const original=http.Server.prototype.listen;http.Server.prototype.listen=function(port,...args){return original.call(this,port+24000,...args);};await import(${JSON.stringify(entry)});`],{env:{...process.env,WECHAT_PAY_ENABLED:'false',WECHAT_PAYOUT_ENABLED:'false',PHONE_AUTH_REQUIRED:'false',ADMIN_TOKEN:adminToken,PUBLIC_BASE_URL:'https://api.example.test'},stdio:['ignore','ignore','inherit']});
const exited=once(child,'exit'),base='http://127.0.0.1:27000/api',admin='http://127.0.0.1:28000',adminHeaders={Authorization:'Bearer '+adminToken};
const post=(url,body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers,'Idempotency-Key':randomUUID()},body:JSON.stringify(body)});
try{
 let ready=false;for(let i=0;i<120;i++){try{if((await fetch(base+'/goods')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}assert.ok(ready);
 assert.equal((await fetch(admin+'/goods-visibility')).status,401);
 assert.equal((await post(admin+'/goods-visibility',{hidden:true,hours:1,revision:0})).status,401);
 let r=await fetch(base+'/goods/'+good);assert.equal(r.status,200);
 const created=await post(base+'/checkout',{goodId:good,expectedPriceMinor:100},buyer.headers);
 assert.equal(created.status,200,await created.clone().text());const order=(await created.json()).order;
 const before=await pool.query('SELECT spendable::text,sale_frozen::text,withdrawal_frozen::text,withdrawable::text FROM wallets WHERE user_id=ANY($1::uuid[]) ORDER BY user_id',[[buyer.id,seller.id]]);
 r=await post(admin+'/goods-visibility',{hidden:true,hours:1,revision:0},adminHeaders);assert.equal(r.status,200);const config=await r.json();
 assert.equal((await post(admin+'/goods-visibility',{hidden:false,hours:1,revision:0},adminHeaders)).status,409,'stale admin cannot overwrite');
 for(const headers of [{},buyer.headers]){
  assert.deepEqual(await (await fetch(base+'/goods?q=隐藏',{headers})).json(),[]);
  assert.deepEqual(await (await fetch(base+'/searches/popular',{headers})).json(),[]);
  assert.equal((await fetch(base+'/goods/'+good,{headers})).status,404);
  const merchant=await (await fetch(base+'/merchants/'+seller.id+'/goods',{headers})).json();assert.deepEqual(merchant.items,[]);
  for(const scope of ['hall','mine','claims'])assert.deepEqual((await (await fetch(base+'/commissions?scope='+scope,{headers})).json()).items,[]);
  assert.equal((await fetch(base+'/commissions/'+commission,{headers})).status,404);
  assert.equal((await fetch(base+'/commissions/settings',{headers})).status,503);
 }
 for(const path of ['/commissions','/commissions/'+commission+'/claim','/commissions/'+commission+'/response','/commissions/'+commission+'/subscription','/commissions/'+commission+'/checkout'])assert.equal((await post(base+path,{},seller.headers)).status,503);
 assert.equal((await fetch(admin+'/commissions', {headers:adminHeaders})).status,200,'admin can still moderate commissions');
 assert.deepEqual((await (await fetch(base+'/my/listings',{headers:seller.headers})).json()).items,[]);
 const snapshot=await (await fetch(base+'/snapshot',{headers:buyer.headers})).json();assert.equal(snapshot.goodsHidden,true);assert.deepEqual(snapshot.listings,[]);assert.ok(snapshot.orders.some(o=>o.id===order.id),'existing order remains visible');
 assert.equal((await post(base+'/checkout',{goodId:good,expectedPriceMinor:100},buyer.headers)).status,503);
 assert.deepEqual((await pool.query('SELECT spendable::text,sale_frozen::text,withdrawal_frozen::text,withdrawable::text FROM wallets WHERE user_id=ANY($1::uuid[]) ORDER BY user_id',[[buyer.id,seller.id]])).rows,before.rows,'visibility changes never move money');
 assert.equal((await pool.query("SELECT count(*)::int n FROM orders WHERE buyer_id=$1",[buyer.id])).rows[0].n,1);
 assert.equal((await post(admin+'/goods-visibility',{hidden:false,hours:1,revision:config.revision},adminHeaders)).status,200);
 assert.equal((await fetch(base+'/goods/'+good)).status,200);
 assert.equal((await fetch(base+'/commissions/'+commission)).status,200,'restoring the same switch restores commissions');
 console.log('GOODS_VISIBILITY_HTTP_PASS auth, stale version, lists, direct links, snapshot, checkout block, existing orders, unchanged wallet, restore');
}finally{
 child.kill('SIGTERM');await exited;
 if(previous)await pool.query("UPDATE site_settings SET settings=$1,revision=$2 WHERE key='goods_visibility'",[previous.settings,previous.revision]);else await pool.query("DELETE FROM site_settings WHERE key='goods_visibility'");
 await pool.end();
}
