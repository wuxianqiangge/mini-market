import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
const {pool}=await import('../../server/src/db.js');pool.options.max=1;await pool.query('SET ROLE shop_runtime');
const {adminUsers,adminReleaseCancelGuard}=await import('../../server/src/operations.js');
after(async()=>{await pool.end();await seed.end();});
async function person(){
 const id=randomUUID();await seed.query("INSERT INTO users(id,openid,nickname) VALUES($1,$2,'后台状态隔离检查')",[id,id]);
 await seed.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);return id;
}
const view=async id=>(await adminUsers(new URLSearchParams({search:id}),'isolated-admin')).items[0];
test('admin user page exposes cancellation state and closure timestamp with actual application role',async()=>{
 const id=await person();let u=await view(id);assert.equal(u.cancelGuard.recentCount,0);assert.equal(u.closed,false);assert.equal(u.merchant.averageScore,null);assert.equal(u.merchant.reviewCount,'0');assert.equal(u.merchant.averageShipMs,null);
 await seed.query("INSERT INTO purchase_cancel_state(user_id,consecutive,window_started_at,last_cancel_at,blocked_until,recent_cancels) VALUES($1,3,now(),now(),now()+interval '3 hours',ARRAY[now(),now(),now()])",[id]);
 u=await view(id);assert.equal(u.cancelGuard.stateVersion.length,32);assert.equal(u.cancelGuard.recentCount,3);assert.equal(u.cancelGuard.canReset,true);
 await seed.query("UPDATE users SET closed_at=now() WHERE id=$1",[id]);u=await view(id);assert.equal(u.closed,true);assert.ok(u.closedAtText);
 await assert.rejects(adminReleaseCancelGuard(id,{expectedUserCode:u.userCode,expectedStateVersion:u.cancelGuard.stateVersion,reason:'已核实但账号注销不可解除'},'isolated-admin'),/注销/);
});
test('release is version checked, audited once and preserves other restrictions and wallet',async()=>{
 const id=await person();await seed.query("INSERT INTO purchase_cancel_state(user_id,consecutive,window_started_at,last_cancel_at,blocked_until,recent_cancels) VALUES($1,3,now(),now(),now()+interval '3 hours',ARRAY[now(),now(),now()])",[id]);
 await seed.query("INSERT INTO account_restrictions(user_id,scope,reason,actor) VALUES($1,'trading','保留既有交易限制','isolated-admin')",[id]);
 let u=await view(id);const body={expectedUserCode:u.userCode,expectedStateVersion:u.cancelGuard.stateVersion,reason:'隔离核查后解除连续取消'};
 await seed.query("UPDATE purchase_cancel_state SET blocked_until=blocked_until+interval '1 second' WHERE user_id=$1",[id]);
 await assert.rejects(adminReleaseCancelGuard(id,body,'isolated-admin'),/状态已变化/);
 u=await view(id);body.expectedStateVersion=u.cancelGuard.stateVersion;
 const results=await Promise.allSettled([adminReleaseCancelGuard(id,body,'isolated-admin'),adminReleaseCancelGuard(id,body,'isolated-admin')]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 u=await view(id);assert.equal(u.cancelGuard.recentCount,0);assert.equal(u.cancelGuard.blocked,false);
 assert.equal(u.restrictions.length,1);assert.equal(u.walletMinor.withdrawable,'0');
 assert.equal((await seed.query("SELECT count(*) n FROM platform_audit WHERE reference=$1 AND action='purchase-cancel-released'",[id])).rows[0].n,'1');
});
