import test,{after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const {pool}=await import('../../server/src/db.js');const {catalog}=await import('../../server/src/catalog.js');
const original=(await pool.query('SELECT ranking_enabled,quota_enabled FROM merchant_rules WHERE id=1')).rows[0];
after(async()=>{await pool.query('UPDATE merchant_rules SET ranking_enabled=$1,quota_enabled=$2 WHERE id=1',[original.ranking_enabled,original.quota_enabled]);await pool.end();});
test('catalog filters first, pins a generation across pages, rechecks restrictions and expires retired cursor',async()=>{
 await pool.query('UPDATE merchant_rules SET ranking_enabled=true,quota_enabled=false WHERE id=1');
 const key=randomUUID(),sellers=[],ids=[];
 const gen=(await pool.query("INSERT INTO merchant_rank_generations(status,policy_revision,policy) VALUES('ready',0,'{}') RETURNING id::text")).rows[0].id;
 for(let i=0;i<6;i++){const s=randomUUID(),g=randomUUID();sellers.push(s);ids.push(g);
  await pool.query("INSERT INTO users(id,openid,nickname) VALUES($1::uuid,$1::text,'榜单测试')",[s]);
  await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[s]);
  await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images,created_at) VALUES($1,$2,$3,'其他',100,1,'[]',now()+$4*interval '1 second')",[g,s,key,i]);
  await pool.query('INSERT INTO merchant_rank_entries VALUES($1,$2,$3,7000,7500,0,0,0,0)',[gen,s,9000-i*100]);
 }
 const query=cursor=>new URLSearchParams({q:key,category:'其他',sort:'performance',compact:'1',limit:'2',...(cursor?{cursor}:{})});
 const first=await catalog({id:sellers[0]},query());assert.deepEqual(first.map(g=>g.id),ids.slice(0,2));
 const cursor=first.at(-1).catalogCursor;
 await pool.query("INSERT INTO merchant_rank_generations(status,policy_revision,policy) VALUES('ready',99,'{}')");
 const second=await catalog({id:sellers[0]},query(cursor));assert.deepEqual(second.map(g=>g.id),ids.slice(2,4));assert.equal(new Set([...first,...second].map(g=>g.id)).size,4);
 const changed=query(cursor);changed.set('q','different');await assert.rejects(catalog({id:sellers[0]},changed),e=>e.status===400);
 await pool.query("INSERT INTO account_restrictions(user_id,scope,active,reason,actor) VALUES($1,'listing',true,'隔离风险限制','isolated')",[sellers[0]]);
 const oldPage=await catalog({id:sellers[0]},query(cursor));assert.equal(oldPage[0].id,ids[2]);
 await pool.query("UPDATE merchant_rank_generations SET status='retiring' WHERE id=$1",[gen]);
 await assert.rejects(catalog({id:sellers[0]},query(cursor)),e=>e.publicCode==='CATALOG_VERSION_EXPIRED');
 const latest=await catalog({id:sellers[0]},new URLSearchParams({q:key,sort:'latest',limit:'2',compact:'1'}));assert.equal(latest[0].id,ids[5]);
});
