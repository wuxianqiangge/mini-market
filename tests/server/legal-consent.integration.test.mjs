import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Strictly isolated database required');
process.env.PHONE_AUTH_REQUIRED='false';
process.env.PUBLIC_BASE_URL='https://api.isolated.invalid';
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1});
const {pool,transaction}=await import('../../server/src/db.js');pool.options.max=1;await pool.query('SET ROLE shop_runtime');
const legal=await import('../../server/src/legal.js');const {login}=await import('../../server/src/security.js');const {saveProfile,catalog,status}=await import('../../server/src/catalog.js');const {checkout,cancel}=await import('../../server/src/orders.js');
const acceptance={serviceAccepted:true,privacyAccepted:true,adultConfirmed:true,serviceVersion:legal.legalVersion,privacyVersion:legal.legalVersion};
after(async()=>{await pool.end();await seed.end();});
async function person(accept=false){const id=randomUUID();await seed.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1,$2,'私密名字',now()-interval '8 days')",[id,id]);await seed.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);if(accept)await transaction(db=>legal.recordLegal(db,id,acceptance));return (await pool.query('SELECT * FROM users WHERE id=$1',[id])).rows[0];}

test('resume restores only existing accounts without creating users or fresh consent',async t=>{
 const fetchBefore=globalThis.fetch,appId=process.env.WECHAT_APP_ID,secret=process.env.WECHAT_APP_SECRET;
 t.after(()=>{globalThis.fetch=fetchBefore;if(appId===undefined)delete process.env.WECHAT_APP_ID;else process.env.WECHAT_APP_ID=appId;if(secret===undefined)delete process.env.WECHAT_APP_SECRET;else process.env.WECHAT_APP_SECRET=secret;});
 process.env.WECHAT_APP_ID='isolated';process.env.WECHAT_APP_SECRET='isolated';let openid;
 globalThis.fetch=async()=>new Response(JSON.stringify({openid}));
 const u=await person(true);openid=u.openid;const before=(await seed.query('SELECT count(*)::int n FROM legal_consents WHERE user_id=$1',[u.id])).rows[0].n;
 const session=await login('isolated-code','',{purpose:'resume'});assert.equal(session.userId,u.id);
 assert.equal((await seed.query('SELECT support_only FROM sessions WHERE user_id=$1',[u.id])).rows[0].support_only,false);
 assert.equal((await seed.query('SELECT count(*)::int n FROM legal_consents WHERE user_id=$1',[u.id])).rows[0].n,before);
 const stale=await person(false);openid=stale.openid;await login('isolated-code','',{purpose:'resume'});
 assert.equal((await seed.query('SELECT support_only FROM sessions WHERE user_id=$1',[stale.id])).rows[0].support_only,true);
 openid=randomUUID();await assert.rejects(login('isolated-code','',{purpose:'resume'}),e=>e.publicCode==='REGISTRATION_REQUIRED');assert.equal((await seed.query('SELECT count(*)::int n FROM users WHERE openid=$1',[openid])).rows[0].n,0);
 openid=u.openid;await seed.query('UPDATE users SET closed_at=now() WHERE id=$1',[u.id]);await assert.rejects(login('isolated-code','',{purpose:'resume'}),e=>e.publicCode==='ACCOUNT_CLOSED');
});
test('actual app role records separate immutable evidence and deduplicates repeated current-version consent',async()=>{
 const u=await person(true);assert.equal((await pool.query('SELECT current_user')).rows[0].current_user,'shop_runtime');assert.equal(legal.currentLegal(u),true);
 const events=(await pool.query('SELECT kind,accepted,content_hash FROM legal_consents WHERE user_id=$1 ORDER BY id',[u.id])).rows;assert.deepEqual(events.map(e=>e.kind),['service','privacy','adult']);assert.ok(events.every(e=>e.accepted&&e.content_hash.length===64));
 await legal.acceptLegal(u,acceptance);assert.equal((await pool.query('SELECT count(*)::int n FROM legal_consents WHERE user_id=$1',[u.id])).rows[0].n,3);
 await assert.rejects(seed.query('DELETE FROM legal_consents WHERE user_id=$1',[u.id]),/immutable/);
});
test('either unchecked document, wrong version or missing adult declaration fails before WeChat exchange',async()=>{
 for(const patch of [{serviceAccepted:false},{privacyAccepted:false},{adultConfirmed:false},{serviceVersion:'old'},{privacyVersion:'old'}])await assert.rejects(login('not-a-real-code','',{...acceptance,...patch}),e=>e.publicCode==='LEGAL_CONSENT_REQUIRED');
});
test('withdrawal invalidates all old sessions; stale profile request cannot republish private identity',async()=>{
 const u=await person(true);await seed.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[randomUUID(),u.id]);await legal.withdrawLegal(u);
 const fresh=(await pool.query('SELECT * FROM users WHERE id=$1',[u.id])).rows[0];assert.equal(legal.currentLegal(fresh),false);assert.equal((await pool.query('SELECT support_only FROM sessions WHERE user_id=$1',[u.id])).rows[0].support_only,true);
 await assert.rejects(saveProfile(u,{publicProfile:true,nickname:'私密名字',avatarUrl:'/static/avatar1.png'}),e=>e.publicCode==='LEGAL_CONSENT_REQUIRED');assert.equal((await pool.query('SELECT public_profile_at FROM users WHERE id=$1',[u.id])).rows[0].public_profile_at,null);
});
test('new order requires seller consent; snapshots mask private names; withdrawal preserves unpaid cancellation',async()=>{
 const b=await person(true),s=await person(),goodId=randomUUID();await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'协议隔离商品','其他',1,2,'[]')",[goodId,s.id]);
 await assert.rejects(checkout(b,{goodId,expectedPriceMinor:1},randomUUID()),/商家需先/);assert.equal((await pool.query('SELECT stock FROM goods WHERE id=$1',[goodId])).rows[0].stock,2);
 await legal.acceptLegal(s,acceptance);const order=(await checkout(b,{goodId,expectedPriceMinor:1},randomUUID())).order;
 const snapshot=(await pool.query('SELECT snapshot FROM orders WHERE id=$1',[order.id])).rows[0].snapshot;assert.match(snapshot.seller,/^藏家/);assert.match(snapshot.buyerName,/^藏家/);assert.ok(!JSON.stringify(snapshot).includes('私密名字'));
 await legal.withdrawLegal(b);await cancel(b,order.id);assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[order.id])).rows[0].status,'CANCELLED');
 await assert.rejects(catalog(null,new URLSearchParams('mine=1')),e=>e.status===401);
});
test('legacy large image cannot be relisted; evidence and original file reference remain intact',async()=>{
 const u=await person(true),image=randomUUID(),good=randomUUID(),filename=image+'.jpg',url=process.env.PUBLIC_BASE_URL+'/images/'+filename;
 await seed.query('INSERT INTO images(id,user_id,filename,bytes) VALUES($1,$2,$3,70469)',[image,u.id,filename]);await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images,status) VALUES($1,$2,'旧图隔离商品','其他',1,1,$3,'off-shelf')",[good,u.id,JSON.stringify([url])]);
 await assert.rejects(status(u,good,'on-sale'),/旧图|50\s?KB|重新上传/);const r=(await pool.query('SELECT images,status FROM goods WHERE id=$1',[good])).rows[0];assert.equal(r.status,'off-shelf');assert.deepEqual(r.images,[url]);assert.equal((await pool.query('SELECT bytes FROM images WHERE id=$1',[image])).rows[0].bytes,70469);
});
