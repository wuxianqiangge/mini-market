import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool,transaction}=await import('../../server/src/db.js');
const {hash}=await import('../../server/src/security.js');
const {acceptLegalFixture}=await import('./legal-fixture.mjs');
async function account(){const id=randomUUID(),token=randomBytes(32).toString('hex');await pool.query("INSERT INTO users(id,openid,nickname) VALUES($1,$2,'悬赏HTTP测试')",[id,id]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);await transaction(db=>acceptLegalFixture(db,{id}));await pool.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[hash(token),id]);return {id,headers:{Authorization:'Bearer '+token,'content-type':'application/json'}};}
const owner=await account(),seller=await account(),stranger=await account(),adminToken=randomBytes(32).toString('hex');
const entry=new URL('../../server/src/server.js',import.meta.url).href;
const child=spawn(process.execPath,['--input-type=module','-e',`import http from 'node:http';const original=http.Server.prototype.listen;http.Server.prototype.listen=function(port,...args){return original.call(this,port+24000,...args);};await import(${JSON.stringify(entry)});`],{env:{...process.env,WECHAT_PAY_ENABLED:'false',WECHAT_PAYOUT_ENABLED:'false',PHONE_AUTH_REQUIRED:'false',ADMIN_TOKEN:adminToken,PUBLIC_BASE_URL:'https://api.example.test'},stdio:['ignore','ignore','inherit']});
const exited=once(child,'exit'),base='http://127.0.0.1:27000/api',admin='http://127.0.0.1:28000';
const post=(url,body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers,'Idempotency-Key':randomUUID()},body:JSON.stringify(body)});
try{
 let ready=false;for(let i=0;i<120;i++){try{if((await fetch(base+'/commissions')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}assert.ok(ready,'isolated HTTP server starts');
 assert.equal((await fetch(base+'/commissions?scope=mine')).status,401);
 assert.equal((await post(base+'/commissions',{})).status,401);
 let r=await post(base+'/commissions',{type:'other',title:'游戏协助HTTP需求',description:'仅在站内沟通',hours:1},owner.headers);assert.equal(r.status,200);const c=await r.json();assert.equal(c.moderation,'pending');
 assert.equal((await fetch(base+'/commissions/'+c.id)).status,404,'unchecked content is not public');
 assert.equal((await fetch(admin+'/commissions')).status,401);
 r=await post(admin+'/commissions/'+c.id+'/moderation',{action:'approve',reason:'隔离人工审核',revision:c.revision},{Authorization:'Bearer '+adminToken});assert.equal(r.status,200);
 r=await fetch(base+'/commissions/'+c.id);assert.equal(r.status,200);let publicView=await r.json();assert.equal(publicView.responses,undefined);assert.equal(publicView.orders,undefined);
 assert.equal((await post(base+'/commissions/'+c.id+'/claim',{note:'自己接单'},owner.headers)).status,400);
 assert.equal((await post(base+'/commissions/'+c.id+'/claim',{note:'我可以提供商品'},seller.headers)).status,200);
 assert.equal((await post(base+'/commissions/'+c.id+'/claim',{note:'后来抢单'},stranger.headers)).status,409);
 assert.equal((await post(base+'/commissions/'+c.id+'/action',{action:'cancel'},stranger.headers)).status,403);
 r=await fetch(base+'/commissions/'+c.id);publicView=await r.json();assert.equal(publicView.status,'in_progress');assert.equal(publicView.responses,undefined);assert.equal(publicView.orders,undefined);
 r=await fetch(base+'/messages/'+seller.id,{headers:owner.headers});assert.equal(r.status,200);const chat=await r.json();assert.equal(chat.items.length,1);assert.equal(chat.items[0].kind,'commission_system');
 const good=randomUUID();await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'接单后的商品','其他',100,1,'[]')",[good,seller.id]);
 assert.equal((await post(base+'/commissions/'+c.id+'/checkout',{goodId:good,expectedPriceMinor:100},stranger.headers)).status,403);
 r=await post(base+'/commissions/'+c.id+'/checkout',{goodId:good,expectedPriceMinor:100},owner.headers);assert.equal(r.status,200);assert.equal((await r.json()).order.status,'PENDING_PAYMENT');
 assert.equal((await post(base+'/commissions/'+c.id+'/action',{action:'cancel'},owner.headers)).status,409,'pending real order still blocks cancelling commission');
 console.log('COMMISSION_HTTP_PASS public privacy, moderation, auth, single claim, system card and real checkout');
}finally{child.kill('SIGTERM');await exited;await pool.end();}
