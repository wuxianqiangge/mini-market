import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool}=await import('../../server/src/db.js');const {createDataRetention}=await import('../../server/src/dataRetention.js');after(()=>pool.end());
test('runtime retention deletes only expired ephemeral fixtures and preserves replay protection',async()=>{
 const db=await pool.connect();try{
  await db.query('SET ROLE shop_runtime');
  for(const t of ['sessions','searches','admin_login_attempts','image_deletion_jobs'])await db.query('CREATE TEMP TABLE '+t+'(LIKE public.'+t+' INCLUDING DEFAULTS INCLUDING CONSTRAINTS)');
  const owner=randomUUID(),hash='a'.repeat(64);
  await db.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()-interval '1 day'),($3,$2,now()+interval '1 day')",[hash,owner,'b'.repeat(64)]);
  await db.query("INSERT INTO searches(user_id,term,day) VALUES($1,'old',CURRENT_DATE-40),($1,'current',CURRENT_DATE)",[owner]);
  await db.query("INSERT INTO admin_login_attempts(ip_hash,created_at) VALUES('old',now()-interval '91 days'),('current',now())");
  const fn=JSON.stringify([randomUUID()+'.jpg']);await db.query("INSERT INTO image_deletion_jobs(id,image_id,filenames,completed_at) VALUES($1,$2,$3,now()-interval '31 days'),($4,$5,$3,NULL)",[randomUUID(),randomUUID(),fn,randomUUID(),randomUUID()]);
  const transaction=async f=>{await db.query('BEGIN');try{const r=await f(db);await db.query('COMMIT');return r;}catch(e){await db.query('ROLLBACK');throw e;}};
  const result=await createDataRetention({transaction})();assert.equal(result.deleted,4);assert.equal(result.counts.sessions,1);assert.equal(result.counts.searches,1);
  for(const t of ['sessions','searches','admin_login_attempts','image_deletion_jobs'])assert.equal((await db.query('SELECT count(*)::int n FROM '+t)).rows[0].n,1);
  await assert.rejects(db.query('DELETE FROM phone_authorization_codes'),/permission denied/);
 }finally{for(const t of ['sessions','searches','admin_login_attempts','image_deletion_jobs'])await db.query('DROP TABLE IF EXISTS pg_temp.'+t);db.release();}
});
