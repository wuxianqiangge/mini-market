import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool}=await import('../../server/src/db.js');const {runMerchantJobs}=await import('../../server/src/merchantJobs.js');
after(()=>pool.end());
test('backfill locks its source batch before acquiring shared summaries',async()=>{
 const b=randomUUID(),s=randomUUID(),g=randomUUID(),tail=BigInt(Date.now());
 const id=n=>'ffffffff-ffff-ffff-ffff-'+n.toString(16).padStart(12,'0');const a=id(tail),z=id(tail+1n),cursor=id(tail-1n);
 const original=(await pool.query("SELECT * FROM merchant_job_state WHERE kind='orders'")).rows[0];
 for(const uid of [b,s]){await pool.query("INSERT INTO users(id,openid) VALUES($1::uuid,$1::text)",[uid]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[uid]);}
 await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'补算锁测试','其他',100,2,'[]')",[g,s]);
 for(const oid of [a,z])await pool.query("INSERT INTO orders(id,good_id,buyer_id,seller_id,price,snapshot,status,category,policy) VALUES($1,$2,$3,$4,100,'{}','CANCELLED','其他','{}')",[oid,g,b,s]);
 // These zero-contribution rows simulate historical orders predating the projection.
 await pool.query('DELETE FROM business_order_projection WHERE order_id=ANY($1::uuid[])',[[a,z]]);
 await pool.query("UPDATE merchant_job_state SET cursor_id=$1,ready=false WHERE kind='orders'",[cursor]);
 const holder=await pool.connect(),probe=await pool.connect();await holder.query('BEGIN');await holder.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[z]);
 const pending=runMerchantJobs({limit:2,budgetMs:2000}).then(value=>({value}),error=>({error}));
 try{
  await new Promise(resolve=>setTimeout(resolve,100));await probe.query('BEGIN');
  await probe.query('SELECT user_id FROM business_user_totals WHERE user_id=$1 FOR UPDATE NOWAIT',[s]);
 }finally{await probe.query('ROLLBACK');probe.release();await holder.query('COMMIT');holder.release();
  const result=await pending;await pool.query("UPDATE merchant_job_state SET cursor_id=$1,ready=$2 WHERE kind='orders'",[original.cursor_id,original.ready]);if(result.error)throw result.error;
 }
});
