import test from 'node:test';
import assert from 'node:assert/strict';
import {scryptSync,randomBytes} from 'node:crypto';
import {createAdminAuth,validPassword,verifyPassword} from '../../server/src/adminAuth.js';
const password=randomBytes(24).toString('hex');
const salt=randomBytes(16).toString('hex');
const encoded='scrypt:'+salt+':'+scryptSync(password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:3,maxmem:67108864}).toString('hex');
function setup({verify}={}){let time=100000,attempts=0,limited=false;const records=[];const env={PUBLIC_BASE_URL:'https://api.example.test',ADMIN_USERNAME:'operator',ADMIN_PASSWORD_HASH:encoded,ADMIN_TOKEN:'a'.repeat(64)};
 const query=async(sql,values)=>{if(sql.startsWith('SELECT count')){const counted=records.filter(row=>row.at>time-900000&&(!sql.includes("NOT LIKE 'reauth:%'")||!row.ip.startsWith('reauth:')));return {rows:[{total:limited?30:counted.length,ip:counted.filter(row=>row.ip===values[0]).length}]};}if(sql.startsWith('INSERT INTO admin_login')){records.push({ip:values[0],at:time});return {rows:[{id:++attempts}]};}return {rows:[]};};
 const auth=createAdminAuth({pool:{query,connect:async()=>({query,release(){}})},env,now:()=>time,...(verify?{verify}:{})});const headers={};const res={setHeader:(k,v)=>{headers[k]=v;}};
 const req={headers:{origin:env.PUBLIC_BASE_URL,'x-real-ip':'192.0.2.11'},method:'POST'};
 return {auth,req,res,headers,attempts:()=>records.map(row=>({...row})),advance:ms=>{time+=ms;},limit:()=>{limited=true;}};
}
test('scrypt verification, minimum length and malformed hashes',async()=>{assert.equal(validPassword('short'),false);assert.equal(await verifyPassword(password,encoded),true);assert.equal(await verifyPassword(password+'-invalid',encoded),false);assert.equal(await verifyPassword(password,'bad'),false);});
test('remote login rejects cross origin and wrong credentials; session uses hardened cookie',async()=>{const f=setup();await assert.rejects(f.auth.login({...f.req,headers:{origin:'https://evil.test'}},f.res,{username:'operator',password}),{status:403});await assert.rejects(f.auth.login(f.req,f.res,{username:'wrong',password}),{status:401});const result=await f.auth.login(f.req,f.res,{username:'operator',password});assert.match(f.headers['Set-Cookie'],/Secure; HttpOnly; SameSite=Strict/);assert.match(f.headers['Set-Cookie'],/^__Host-market_admin=/);assert.equal(result.actor,'admin:operator');});
test('CSRF, reauthentication, logout and idle expiration enforce server-side limits',async()=>{const f=setup();const result=await f.auth.login(f.req,f.res,{username:'operator',password});f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];assert.throws(()=>f.auth.authorize(f.req),{status:403});f.req.headers['x-csrf-token']=result.csrf;assert.equal(f.auth.authorize(f.req),'admin:operator');f.advance(600001);assert.throws(()=>f.auth.authorize(f.req),{publicCode:'ADMIN_REAUTH'});await f.auth.reauth(f.req,{password});assert.equal(f.auth.authorize(f.req),'admin:operator');f.auth.logout(f.req,f.res);assert.throws(()=>f.auth.session(f.req),{status:401});const again=await f.auth.login(f.req,f.res,{username:'operator',password});f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=again.csrf;f.advance(1800001);assert.throws(()=>f.auth.session(f.req),{status:401});});
test('persistent attempt limit blocks valid passwords too and duplicate cookies are rejected',async()=>{const f=setup();f.limit();await assert.rejects(f.auth.login(f.req,f.res,{username:'operator',password}),{status:429});f.req.headers.cookie='__Host-market_admin=a; __Host-market_admin=b';assert.throws(()=>f.auth.session(f.req),{status:401});});

test('automatic attention polls cannot renew an idle administrator session',async()=>{const f=setup();await f.auth.login(f.req,f.res,{username:'operator',password});f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.method='GET';for(let i=0;i<29;i++){f.advance(60000);assert.equal(f.auth.authorize(f.req,{touch:false}),'admin:operator');}f.advance(60001);assert.throws(()=>f.auth.authorize(f.req,{touch:false}),{status:401});});

test('anonymous login budget exhaustion cannot block an existing authenticated session reauthentication',async()=>{
 const f=setup({verify:async value=>value===password});
 const login=await f.auth.login(f.req,f.res,{username:'operator',password});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=login.csrf;
 f.advance(600001);f.limit();
 await assert.rejects(f.auth.login(f.req,f.res,{username:'operator',password}),{status:429});
 assert.deepEqual(await f.auth.reauth(f.req,{password}),{ok:true});
 assert.equal(f.auth.authorize(f.req),'admin:operator');
 assert.equal(f.attempts().filter(row=>row.ip.startsWith('reauth:')).length,1);
});

test('reauthentication budgets count successful and failed attempts per session and recover after the window',async()=>{
 let verifications=0;const f=setup({verify:async value=>{verifications++;return value===password;}});
 const login=await f.auth.login(f.req,f.res,{username:'operator',password});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=login.csrf;
 for(let i=0;i<2;i++)await assert.rejects(f.auth.reauth(f.req,{password:'wrong'}),{status:401});
 for(let i=0;i<3;i++)assert.deepEqual(await f.auth.reauth(f.req,{password}),{ok:true});
 assert.equal(verifications,6);
 await assert.rejects(f.auth.reauth(f.req,{password}),{status:429});assert.equal(verifications,6);
 const firstReq={...f.req,headers:{...f.req.headers}};
 const second=await f.auth.login(f.req,f.res,{username:'operator',password});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=second.csrf;
 assert.deepEqual(await f.auth.reauth(f.req,{password}),{ok:true});
 f.advance(15*60000+1);
 assert.deepEqual(await f.auth.reauth(firstReq,{password}),{ok:true});
});

test('independent reauthentication budget never bypasses session, origin or CSRF checks',async()=>{
 let verifications=0;const f=setup({verify:async value=>{verifications++;return value===password;}});
 const login=await f.auth.login(f.req,f.res,{username:'operator',password});
 await assert.rejects(f.auth.reauth(f.req,{password}),{status:401});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];
 await assert.rejects(f.auth.reauth(f.req,{password}),{status:403});
 f.req.headers['x-csrf-token']=login.csrf;
 await assert.rejects(f.auth.reauth({...f.req,headers:{...f.req.headers,origin:'https://evil.test'}},{password}),{status:403});
 assert.equal(verifications,1);
 f.advance(1800001);await assert.rejects(f.auth.reauth(f.req,{password}),{status:401});
 assert.equal(verifications,1);
});

test('reauthentication audit records do not consume the persistent anonymous source budget',async()=>{
 const f=setup({verify:async value=>value===password});
 const login=await f.auth.login(f.req,f.res,{username:'operator',password});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=login.csrf;
 for(let i=0;i<5;i++)await f.auth.reauth(f.req,{password});
 for(let i=0;i<9;i++)await assert.rejects(f.auth.login(f.req,f.res,{username:'operator',password:'wrong'}),{status:401});
 await assert.rejects(f.auth.login(f.req,f.res,{username:'operator',password}),{status:429});
 assert.equal(f.attempts().filter(row=>row.ip.startsWith('reauth:')).length,5);
 assert.equal(f.attempts().filter(row=>!row.ip.startsWith('reauth:')).length,10);
});

test('reauthentication still shares the two-password-verification concurrency ceiling',async()=>{
 const pending=[];let hold=false;
 const f=setup({verify:async value=>{if(hold)await new Promise(resolve=>pending.push(resolve));return value===password;}});
 const login=await f.auth.login(f.req,f.res,{username:'operator',password});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=login.csrf;hold=true;
 const first=f.auth.reauth(f.req,{password}),second=f.auth.reauth(f.req,{password});
 try{
  await assert.rejects(f.auth.reauth(f.req,{password}),{status:429});
  assert.equal(pending.length,2);
 }finally{for(const release of pending)release();}
 await Promise.all([first,second]);
});

test('logout during password verification cannot revive the old session',async()=>{
 let hold=false,release;
 const f=setup({verify:async()=>{if(hold)await new Promise(resolve=>{release=resolve;});return true;}});
 const login=await f.auth.login(f.req,f.res,{username:'operator',password});
 f.req.headers.cookie=f.headers['Set-Cookie'].split(';')[0];f.req.headers['x-csrf-token']=login.csrf;hold=true;
 const reauth=f.auth.reauth(f.req,{password});
 await Promise.resolve();await Promise.resolve();
 f.auth.logout(f.req,f.res);release();
 await assert.rejects(reauth,{status:401});assert.throws(()=>f.auth.session(f.req),{status:401});
});
