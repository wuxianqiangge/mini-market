import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
const {pool}=await import('../../server/src/db.js');pool.options.max=1;await pool.query('SET ROLE shop_runtime');
const {closureReview,closeAccount,restoreAccount}=await import('../../server/src/closureReview.js');
const {adminUsers}=await import('../../server/src/operations.js');
const security=await import('../../server/src/security.js');
const {legalAcceptance}=await import('./legal-fixture.mjs');
const {inboxSummary}=await import('../../server/src/inbox.js');
after(async()=>{await pool.end();await seed.end();});
async function person(){const id=randomUUID();await seed.query("INSERT INTO users(id,openid,nickname) VALUES($1,$2,'恢复账号隔离测试')",[id,id]);await seed.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);return id;}
test('restoration retains identity and restrictions, keeps goods down, revokes sessions and prevents stale replay',async()=>{
 const id=await person(),good=randomUUID(),token='ac'.repeat(32);
 await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'恢复保持下架','其他',100,1,'[]')",[good,id]);
 await seed.query("INSERT INTO account_restrictions(user_id,scope,reason,actor) VALUES($1,'trading','既有风控继续保留','fixture')",[id]);
 const original=(await seed.query('SELECT public_no FROM users WHERE id=$1',[id])).rows[0];
 const active=await closureReview(id),closeBody={identityVerified:true,reason:'隔离测试已核实本人注销申请',expectedUserCode:active.userCode,expectedAccountVersion:active.accountVersion};
 await closeAccount(id,closeBody,'isolated-admin');const closed=await closureReview(id);assert.equal(closed.canRestore,true);
 const newerClosed=await person(),otherReview=await closureReview(newerClosed);
 await closeAccount(newerClosed,{identityVerified:true,reason:'较新的隔离注销用于缓存校验',expectedUserCode:otherReview.userCode,expectedAccountVersion:otherReview.accountVersion},'isolated-admin');
 const privacyBefore=(await inboxSummary({id})).privacyVersion;
 await assert.rejects(pool.query('UPDATE users SET closed_at=NULL WHERE id=$1',[id]),/cannot be reopened/);
 const body={requestId:randomUUID(),identityVerified:true,reason:'隔离测试已核实本人恢复申请',expectedUserCode:closed.userCode,expectedAccountVersion:closed.accountVersion};
 await assert.rejects(restoreAccount(id,{...body,identityVerified:false},'isolated-admin'),/核实/);
 // An unexpected session in the closed period must not revive after recovery.
 await seed.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[security.hash(token),id]);
 await restoreAccount(id,body,'isolated-admin');const restored=await closureReview(id);assert.equal(restored.closed,false);assert.equal(restored.userCode,active.userCode);
 assert.notEqual((await inboxSummary({id})).privacyVersion,privacyBefore,'restoration invalidates public identity caches even when another closed account is newer');
 const u=(await seed.query('SELECT * FROM users WHERE id=$1',[id])).rows[0];assert.equal(u.public_no,original.public_no);assert.equal(u.openid,id);
 assert.equal((await seed.query('SELECT status FROM goods WHERE id=$1',[good])).rows[0].status,'off-shelf');
 assert.equal((await seed.query('SELECT active FROM account_restrictions WHERE user_id=$1',[id])).rows[0].active,true);
 await assert.rejects(security.authenticate({headers:{authorization:'Bearer '+token}}),/登录已过期/);
 assert.equal((await restoreAccount(id,body,'isolated-admin')).alreadyRestored,true);
 assert.equal((await seed.query('SELECT count(*) n FROM account_restorations WHERE user_id=$1',[id])).rows[0].n,'1');
 const audit=(await seed.query('SELECT * FROM account_restorations WHERE user_id=$1',[id])).rows[0];assert.ok(audit.closed_at);assert.equal(audit.closure_reason,closeBody.reason);
 await assert.rejects(pool.query("UPDATE account_restorations SET reason='不可改历史' WHERE id=$1",[body.requestId]),/permission|append-only/);
 await assert.rejects(closeAccount(id,closeBody,'isolated-admin'),/状态已变化/);
 await assert.rejects(restoreAccount(id,{...body,requestId:randomUUID()},'isolated-admin'),/状态已变化/);
 const oldFetch=globalThis.fetch,oldApp=process.env.WECHAT_APP_ID,oldSecret=process.env.WECHAT_APP_SECRET;
 try{process.env.WECHAT_APP_ID='isolated-restore';process.env.WECHAT_APP_SECRET='isolated';globalThis.fetch=async()=>Response.json({openid:id});const login=await security.login('restore-code','',legalAcceptance);assert.equal(login.userId,id);assert.equal((await security.authenticate({headers:{authorization:'Bearer '+login.token}})).id,id);}
 finally{globalThis.fetch=oldFetch;if(oldApp===undefined)delete process.env.WECHAT_APP_ID;else process.env.WECHAT_APP_ID=oldApp;if(oldSecret===undefined)delete process.env.WECHAT_APP_SECRET;else process.env.WECHAT_APP_SECRET=oldSecret;}
 const closeAgain={...closeBody,expectedAccountVersion:restored.accountVersion};await closeAccount(id,closeAgain,'isolated-admin');
 await assert.rejects(restoreAccount(id,body,'isolated-admin'),/状态再次变化/);assert.equal((await closureReview(id)).closed,true);
});
test('admin buyer and seller views filter before pagination and preserve exact searches',async()=>{
 const seller=await person(),buyer=await person(),unused=await person(),gid=randomUUID();
 await seed.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'角色浏览','其他',100,1,'[]')",[gid,seller]);
 const buyerCode=(await closureReview(buyer)).userCode,sellerCode=(await closureReview(seller)).userCode;
 await seed.query(`INSERT INTO orders(id,good_id,buyer_id,seller_id,price,snapshot,status,category,policy,payment_expires_at) VALUES($1,$2,$3,$4,100,'{}','PENDING_PAYMENT','其他','{}',now()+interval '1 hour')`,[randomUUID(),gid,buyer,seller]);
 const view=(role,search)=>adminUsers(new URLSearchParams({role,search}),'isolated-admin');
 assert.equal((await view('buyer',buyerCode)).items[0].orderSummary.bought,'1');assert.equal((await view('seller',buyerCode)).items.length,0);
 const s=(await view('seller',sellerCode)).items[0];assert.equal(s.productCount,'1');assert.equal(s.orderSummary.sold,'1');
 assert.equal((await view('buyer',sellerCode)).items.length,0);assert.equal((await view('all',(await closureReview(unused)).userCode)).items.length,1);
 await assert.rejects(view('invalid',''),/视角无效/);
});
