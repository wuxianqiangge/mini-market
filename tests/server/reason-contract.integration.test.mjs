import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Isolated test database required');
const {default:pg}=await import('../../server/node_modules/pg/lib/index.js');
const seed=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
const {pool}=await import('../../server/src/db.js');pool.options.max=1;await pool.query('SET ROLE shop_runtime');
const {accountFunds,correctFunds}=await import('../../server/src/adminFunds.js');
const {closureReview,closeAccount,restoreAccount}=await import('../../server/src/closureReview.js');
const {adminReleaseCancelGuard}=await import('../../server/src/operations.js');
after(async()=>{await pool.end();await seed.end();});
async function person(){const id=randomUUID();await seed.query("INSERT INTO users(id,openid,nickname) VALUES($1,$2,'原因规则隔离测试')",[id,id]);await seed.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);return id;}
for(const reason of ['核','核'.repeat(2000)])test(`actual runtime role persists ${reason.length}-character reasons without relaxing authorization`,async()=>{
 assert.equal((await pool.query('SELECT current_user')).rows[0].current_user,'shop_runtime');
 const closedId=await person(),v=await closureReview(closedId);
 await closeAccount(closedId,{identityVerified:true,reason,expectedUserCode:v.userCode,expectedAccountVersion:v.accountVersion},'isolated-reason');
 const closed=await closureReview(closedId),body={requestId:randomUUID(),identityVerified:true,reason,expectedUserCode:closed.userCode,expectedAccountVersion:closed.accountVersion};
 await assert.rejects(restoreAccount(closedId,{...body,identityVerified:false},'isolated-reason'),/核实/);
 await restoreAccount(closedId,body,'isolated-reason');assert.equal((await closureReview(closedId)).closed,false);
 assert.equal((await seed.query('SELECT reason FROM account_restorations WHERE id=$1',[body.requestId])).rows[0].reason,reason);
 const id=await person(),funds=await accountFunds(id),correction={requestId:randomUUID(),amountMinor:1,reason,evidence:reason,externalReference:'reason:'+randomUUID(),expectedUserCode:funds.userCode,expectedIncomeMinor:funds.incomeMinor,fundingVerified:true};
 await assert.rejects(correctFunds(id,{...correction,fundingVerified:false},'isolated-reason'),/资金来源/);
 await correctFunds(id,correction,'isolated-reason');assert.equal((await accountFunds(id)).incomeMinor,'1');
 await seed.query("INSERT INTO purchase_cancel_state(user_id,consecutive,window_started_at,last_cancel_at,blocked_until,recent_cancels) VALUES($1,3,now(),now(),now()+interval '3 hours',ARRAY[now(),now(),now()])",[id]);
 const version=(await seed.query('SELECT md5(row_to_json(s)::text) version FROM purchase_cancel_state s WHERE user_id=$1',[id])).rows[0].version;
 await adminReleaseCancelGuard(id,{expectedUserCode:funds.userCode,expectedStateVersion:version,reason},'isolated-reason');
 assert.equal((await seed.query('SELECT consecutive FROM purchase_cancel_state WHERE user_id=$1',[id])).rows[0].consecutive,0);
});
