import {acceptLegalFixture} from './legal-fixture.mjs';
import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import pg from '../../server/node_modules/pg/lib/index.js';import {createChatRetention} from '../../server/src/chatRetention.js';
assert.equal(new URL(process.env.DATABASE_URL).pathname,'/mini_market_integration_test');
const db=new pg.Client({connectionString:process.env.DATABASE_URL});await db.connect();
try{
 await db.query(`CREATE TEMP TABLE users(id uuid);CREATE TEMP TABLE messages(id bigint PRIMARY KEY,sender_id uuid,recipient_id uuid,created_at timestamptz);
 CREATE TEMP TABLE orders(buyer_id uuid,seller_id uuid,status text,dispute_status text,completed_at timestamptz,cancelled_at timestamptz,refunded_at timestamptz);
 CREATE TEMP TABLE request_keys(kind text,result jsonb);`);
 const run=createChatRetention({transaction:async fn=>{await db.query('BEGIN');try{const r=await fn(db);await db.query('COMMIT');return r;}catch(e){await db.query('ROLLBACK');throw e;}}});
 const cases=[['ordinary',null,null,null,true],['active','WAITING_DELIVERY','none',null,false],['disputed','DISPUTED','open',null,false],['refunding','REFUNDING','resolved',null,false],['recentComplete','COMPLETED','resolved','1 day',false],['oldComplete','COMPLETED','resolved','8 days',true],['oldCancel','CANCELLED','none','8 days',true],['oldRefund','REFUNDED','resolved','8 days',true],['missingTerminal','COMPLETED','none',null,false],['openTerminal','COMPLETED','open','8 days',false]];
 const self=randomUUID();const ids=new Map(cases.map(c=>[c[0],randomUUID()]));await db.query('INSERT INTO users SELECT unnest($1::uuid[])',[[self,...ids.values()]]);
 let id=1;for(const [peer,status,dispute,age]of cases){await db.query("INSERT INTO messages VALUES($1,$2,$3,now()-interval '8 days')",[id,self,ids.get(peer)]);await db.query("INSERT INTO request_keys VALUES('message',jsonb_build_object('id',$1::text,'content','old secret'))",[String(id)]);if(status)await db.query("INSERT INTO orders VALUES($1,$5,$2,$3,CASE WHEN $2='COMPLETED' THEN now()-$4::interval END,CASE WHEN $2='CANCELLED' THEN now()-$4::interval END,CASE WHEN $2='REFUNDED' THEN now()-$4::interval END)",[ids.get(peer),status,dispute,age,self]);id++;}
 await db.query("INSERT INTO messages VALUES(99,$1,$2,now()-interval '6 days')",[self,ids.get('ordinary')]);
 const result=await run();assert.equal(result.deleted,4);const left=new Set((await db.query('SELECT recipient_id FROM messages WHERE id<>99')).rows.map(r=>r.recipient_id));for(const [peer,,,,removed]of cases)assert.equal(!left.has(ids.get(peer)),removed,peer);assert.equal((await db.query('SELECT 1 FROM messages WHERE id=99')).rowCount,1);
 assert.equal((await db.query('SELECT count(*) FROM request_keys WHERE result=$1::jsonb',[JSON.stringify({expired:true})])).rows[0].count,'4');assert.equal((await run()).deleted,0);
 await db.query("INSERT INTO messages VALUES(100,$1,$2,now()-interval '9 days'),(101,$1,$2,now()-interval '9 days')",[self,ids.get('ordinary')]);assert.equal((await run({limit:1})).deleted,1);assert.equal((await run()).deleted,1);
 console.log(JSON.stringify({retentionSqlCases:cases.length,recentMessagesProtected:true,replayTextScrubbed:true,batchBoundVerified:true,retryIdempotent:true,temporaryTablesOnly:true}));
}finally{await db.end();}

// Real runtime tables in the isolated database: commit checkout after candidate
// selection but before cleanup locks/rechecks, reproducing the stale-snapshot race.
process.env.PHONE_AUTH_REQUIRED='false';
const {pool,transaction}=await import('../../server/src/db.js');const {checkout}=await import('../../server/src/orders.js');
try{
 const buyer={id:randomUUID(),nickname:'retention buyer'},seller={id:randomUUID(),nickname:'retention seller'},gid=randomUUID();
 for(const u of [buyer,seller]){await pool.query("INSERT INTO users(id,openid,nickname,created_at) VALUES($1::uuid,$1::text,$2,now()-interval '8 days')",[u.id,u.nickname]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[u.id]);await acceptLegalFixture(pool,u);}
 await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'retention race','其他',100,1,'[]')",[gid,seller.id]);
 const message=(await pool.query("INSERT INTO messages(sender_id,recipient_id,content,created_at) VALUES($1,$2,'protected',now()-interval '8 days') RETURNING id",[buyer.id,seller.id])).rows[0];let raced=false;
 const cleanup=createChatRetention({transaction:fn=>transaction(async client=>fn({query:async(sql,args)=>{const r=await client.query(sql,args);if(sql.startsWith('SELECT m.id')&&!raced){raced=true;await checkout(buyer,{goodId:gid,expectedPriceMinor:100},randomUUID());}return r;}}))});
 await cleanup();assert.equal(raced,true);assert.equal((await pool.query('SELECT 1 FROM messages WHERE id=$1',[message.id])).rowCount,1);
 console.log(JSON.stringify({realConcurrentCheckoutProtected:true}));
}finally{await pool.end();}

