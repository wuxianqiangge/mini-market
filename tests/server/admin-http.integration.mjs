import mockIdentity from '../offline-identity.cjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,scryptSync,randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL).pathname!=='/mini_market_integration_test')throw new Error('Requires isolated database');
const {pool}=await import('../../server/src/db.js');
await pool.query('DELETE FROM admin_login_attempts');
// This suite must also work after an authorized test-data reset.
if(!(await pool.query('SELECT 1 FROM goods LIMIT 1')).rowCount){const id=randomUUID();await pool.query("INSERT INTO users(id,openid,nickname) VALUES($1,$2,'隔离后台检查')",[id,id]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'隔离后台商品','其他',100,1,'[]')",[randomUUID(),id]);}
const closureFixture=randomUUID();
await pool.query("INSERT INTO users(id,openid,nickname) VALUES($1,$2,'隔离注销HTTP检查')",[closureFixture,closureFixture]);
await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[closureFixture]);
await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'隔离注销商品','其他',100,1,'[]')",[randomUUID(),closureFixture]);
const phoneFixture=(await pool.query('SELECT id FROM users WHERE phone_verified_at IS NOT NULL ORDER BY phone_verified_at DESC LIMIT 1')).rows[0];await pool.end();
const password=randomBytes(24).toString('hex'),salt=randomBytes(16),token=randomBytes(32).toString('hex');
const hash='scrypt:'+salt.toString('hex')+':'+scryptSync(password,salt,32,{N:32768,r:8,p:3,maxmem:67108864}).toString('hex');
const entry=new URL('../../server/src/server.js',import.meta.url).href;
const child=spawn(process.execPath,['--input-type=module','-e',`import http from 'node:http';const original=http.Server.prototype.listen;http.Server.prototype.listen=function(port,...args){return original.call(this,port+10000,...args);};await import(${JSON.stringify(entry)});`],{env:{...process.env,PHONE_ENCRYPTION_KEY:'11'.repeat(32),ADMIN_TOKEN:token,ADMIN_USERNAME:'operator',ADMIN_PASSWORD_HASH:hash,PUBLIC_BASE_URL:'https://api.example.test'},stdio:['ignore','ignore','inherit']});
const exited=once(child,'exit');
const base='http://127.0.0.1:14000';
const headers={'X-Admin-Remote':'1',Origin:'https://api.example.test','Content-Type':'application/json'};
try{
 let ready=false;for(let i=0;i<40;i++){try{const r=await fetch(base);if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready);
 let r=await fetch(base,{headers});assert.match(await r.text(),/登录管理后台/);
 r=await fetch(base+'/users',{headers:{...headers,Authorization:'Bearer '+token}});assert.equal(r.status,401,'remote must reject local bearer');
 r=await fetch(base+'/auth/login',{method:'POST',headers:{...headers,Origin:'https://evil.test'},body:JSON.stringify({username:'operator',password})});assert.equal(r.status,403);
 r=await fetch(base+'/auth/login',{method:'POST',headers,body:JSON.stringify({username:'operator',password:password+'-invalid'})});assert.equal(r.status,401);
 r=await fetch(base+'/auth/login',{method:'POST',headers,body:JSON.stringify({username:'operator',password})});assert.equal(r.status,200);const session=await r.json();const cookie=r.headers.get('set-cookie').split(';')[0];
 const authenticated={...headers,Cookie:cookie,'X-CSRF-Token':session.csrf};
 for(const path of ['/merchant-rules','/business-fees','/merchant-ranking','/reviews','/users/'+closureFixture+'/business','/users/'+closureFixture+'/merchant-permission']){r=await fetch(base+path,{headers:authenticated});assert.equal(r.status,200,path);}
 for(const path of ['/users/'+closureFixture+'/cancel-guard/release','/merchant-rules','/users/'+closureFixture+'/merchant-permission','/reviews/'+mockIdentity.sampleId(1)+'/moderation']){r=await fetch(base+path,{method:'POST',headers:{...authenticated,'X-CSRF-Token':'wrong'},body:'{}'});assert.equal(r.status,403,'merchant/review changes require CSRF: '+path);}

 r=await fetch(base+'/users/'+closureFixture+'/cancel-guard/release',{method:'POST',headers:authenticated,body:'{}'});assert.equal(r.status,400,'cancel release route validates reviewed state and reason');
 r=await fetch(base+'/users',{headers:authenticated});assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
 if(phoneFixture){r=await fetch(base+'/users?search='+phoneFixture.id,{headers:authenticated});assert.equal(r.status,200);const listed=(await r.json()).items[0];assert.equal(listed.phoneNumber,mockIdentity.fullPhone);assert.equal(listed.phone_ciphertext,undefined);}
 r=await fetch(base+'/goods?status=all',{headers:authenticated});assert.equal(r.status,200);const products=await r.json();assert.ok(products.items[0].goodCode.startsWith('G'));assert.ok(products.items[0].sellerCode.startsWith('U'));
 r=await fetch(base+'/withdrawals?status=all',{headers:authenticated});assert.equal(r.status,200);const withdrawals=await r.json();if(withdrawals.items.length){assert.ok(withdrawals.items[0].withdrawalCode.startsWith('W'));assert.ok(withdrawals.items[0].userCode.startsWith('U'));}
 r=await fetch(base+'/platform-audit',{headers:authenticated});assert.equal(r.status,200);
 r=await fetch(base+'/attention',{headers:authenticated});assert.equal(r.status,200);const attention=await r.json();assert.equal(typeof attention.accounting.ok,'boolean');
 r=await fetch(base+'/overview',{headers:authenticated});assert.equal(r.status,200);assert.equal(typeof (await r.json()).total,'string');
 r=await fetch(base+'/users',{headers:authenticated});const users=await r.json();assert.ok(users.items[0].userCode.startsWith('U'));assert.equal(typeof users.items[0].orderSummary.total,'string');
 r=await fetch(base+'/users/'+users.items[0].userId+'/closure-review',{headers:authenticated});assert.equal(r.status,200);const closure=await r.json();assert.equal(closure.assessmentOnly,true);assert.equal(closure.closureImplemented,true);
 r=await fetch(base+'/users/'+closureFixture+'/closure-review',{headers:authenticated});assert.equal(r.status,200);const closable=await r.json();assert.equal(closable.canClose,true);
 const closeBody={identityVerified:true,reason:'隔离测试已核实本人注销申请',expectedUserCode:closable.userCode,expectedAccountVersion:closable.accountVersion};
 r=await fetch(base+'/users/'+closureFixture+'/close',{method:'POST',headers:authenticated,body:JSON.stringify(closeBody)});assert.equal(r.status,200,'eligible account closes through actual remote-admin route');assert.equal((await r.json()).ok,true);
 r=await fetch(base+'/users/'+closureFixture+'/closure-review',{headers:authenticated});assert.equal((await r.json()).closed,true);
 r=await fetch(base+'/users/'+closureFixture+'/close',{method:'POST',headers:authenticated,body:JSON.stringify(closeBody)});assert.equal(r.status,200);assert.equal((await r.json()).alreadyClosed,true,'uncertain closure retry is idempotent');
 r=await fetch(base+'/users/'+closureFixture+'/closure-review',{headers:authenticated});const closedReview=await r.json();assert.equal(closedReview.canRestore,true);
 const restoreBody={requestId:randomUUID(),identityVerified:true,reason:'已核实本人恢复账号申请',expectedUserCode:closedReview.userCode,expectedAccountVersion:closedReview.accountVersion};
 r=await fetch(base+'/users/'+closureFixture+'/restore',{method:'POST',headers:{...authenticated,'X-CSRF-Token':'wrong'},body:JSON.stringify(restoreBody)});assert.equal(r.status,403);
 r=await fetch(base+'/users/'+closureFixture+'/restore',{method:'POST',headers:authenticated,body:JSON.stringify(restoreBody)});assert.equal(r.status,200);assert.equal((await r.json()).ok,true);
 r=await fetch(base+'/users/'+closureFixture+'/restore',{method:'POST',headers:authenticated,body:JSON.stringify(restoreBody)});assert.equal(r.status,200);assert.equal((await r.json()).alreadyRestored,true);
 r=await fetch(base+'/users/'+closureFixture+'/close',{method:'POST',headers:authenticated,body:JSON.stringify(closeBody)});assert.equal(r.status,409,'stale closure cannot close a restored account');
 r=await fetch(base+'/users/'+users.items[0].userId+'/funds',{headers:authenticated});assert.equal(r.status,200);const funds=await r.json();assert.equal(funds.userCode,users.items[0].userCode);assert.equal(typeof funds.incomeMinor,'string');
 r=await fetch(base+'/users/'+users.items[0].userId+'/funds/correct',{method:'POST',headers:{...authenticated,'X-CSRF-Token':'wrong'},body:'{}'});assert.equal(r.status,403);
 r=await fetch(base+'/users/'+users.items[0].userId+'/funds/correct',{method:'POST',headers:authenticated,body:'{}'});assert.equal(r.status,400,'invalid correction must not write');
 r=await fetch(base+'/orders?status=all',{headers:authenticated});assert.equal(r.status,200);const refundFixture=(await r.json()).items[0];
 if(refundFixture){r=await fetch(base+'/orders/'+refundFixture.id+'/admin-refund',{headers:authenticated});assert.equal(r.status,200);assert.equal(typeof (await r.json()).canRefund,'boolean');}
 r=await fetch(base+'/users/'+users.items[0].userId+'/orders',{headers:authenticated});assert.equal(r.status,200);assert.equal(typeof (await r.json()).summary.active,'string');
 r=await fetch(base+'/orders?scope=complaints',{headers:authenticated});assert.equal(r.status,200);
 r=await fetch(base+'/orders/'+mockIdentity.sampleId(1)+'/resolve',{method:'POST',headers:authenticated,body:JSON.stringify({action:'refund',note:'旧页面应刷新'})});assert.equal(r.status,409);
 r=await fetch(base+'/payment-config',{headers:authenticated});assert.equal(r.status,200);assert.equal((await r.json()).enabled,false);
 r=await fetch('http://127.0.0.1:13000/api/payments/wechat/payment-notify',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.ok(r.status>=400,'unsigned notification must fail closed');
 r=await fetch(base+'/controls',{method:'POST',headers:{...authenticated,'X-CSRF-Token':'wrong'},body:'{}'});assert.equal(r.status,403);
 r=await fetch(base+'/controls',{headers:authenticated});assert.equal(r.status,200);const originalControls=await r.json();
 r=await fetch(base+'/controls',{method:'POST',headers:authenticated,body:JSON.stringify(originalControls)});assert.equal(r.status,409,'public cookie saves require a snapshot');
 r=await fetch(base+'/controls',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(originalControls)});assert.equal(r.status,409,'public local bearer saves also require a snapshot');
 try{
  const baseline={...originalControls,orders_open:true,withdrawals_open:true,settlements_open:true};
  r=await fetch(base+'/controls',{method:'POST',headers:authenticated,body:JSON.stringify({...baseline,expected:originalControls})});assert.equal(r.status,200);
  r=await fetch(base+'/controls/pause',{method:'POST',headers:authenticated,body:JSON.stringify({confirm:true,reason:'isolated HTTP CAS regression'})});assert.equal(r.status,200);
  r=await fetch(base+'/controls',{method:'POST',headers:authenticated,body:JSON.stringify({...baseline,expected:baseline})});assert.equal(r.status,409,'stale public save must not reopen an emergency pause');
  r=await fetch(base+'/controls',{headers:authenticated});const paused=await r.json();assert.equal(paused.orders_open,false);assert.equal(paused.withdrawals_open,false);assert.equal(paused.settlements_open,false);
 }finally{
  r=await fetch(base+'/controls',{headers:authenticated});const current=await r.json();r=await fetch(base+'/controls',{method:'POST',headers:authenticated,body:JSON.stringify({...originalControls,expected:current})});assert.equal(r.status,200,'restore isolated settings using a fresh snapshot');
 }
 r=await fetch(base+'/auth/logout',{method:'POST',headers:authenticated,body:'{}'});assert.equal(r.status,200);
 r=await fetch(base+'/users',{headers:authenticated});assert.equal(r.status,401);
 console.log('PASS: isolated HTTP login, remote bearer rejection, Origin, CSRF, cookie authentication and logout revocation');
}finally{child.kill('SIGTERM');await exited;}
