import {acceptLegalFixture} from './legal-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from '../../server/node_modules/pg/lib/index.js';
import WebSocket from '../../server/node_modules/ws/wrapper.mjs';
import {createRealtime} from '../../server/src/realtime.js';
import {pool,transaction} from '../../server/src/db.js';
import {authenticate} from '../../server/src/security.js';
import {checkout,cancel} from '../../server/src/orders.js';
if(new URL(process.env.DATABASE_URL).pathname!=='/mini_market_integration_test')throw Error('Requires isolated database');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(predicate){for(let i=0;i<80;i++){if(predicate())return;await pause(10);}throw Error('Realtime delivery timed out');}

test('database commit drives authenticated WSS-style hints across connections; rollback and revoked sessions stay isolated',async()=>{
 const users=[randomUUID(),randomUUID(),randomUUID()],tokens=users.map(()=>randomBytes(32).toString('hex'));
 const listener=()=>new pg.Client({connectionString:process.env.DATABASE_URL});
 const server=http.createServer(),rt=createRealtime({server,authenticate,allowedOrigins:['https://market.example.invalid'],createListener:listener});const sockets=[];
 try{
  await transaction(async db=>{for(let i=0;i<users.length;i++){
   await db.query("INSERT INTO users(id,openid,nickname) VALUES($1::uuid,$1::text,'隔离实时测试')",[users[i]]);
   await db.query('INSERT INTO wallets(user_id) VALUES($1)',[users[i]]);await acceptLegalFixture(db,{id:users[i]});
   await db.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",[createHash('sha256').update(tokens[i]).digest('hex'),users[i]]);
  }});
  await rt.start();server.listen(0,'127.0.0.1');await once(server,'listening');const events=users.map(()=>[]);
  for(let i=0;i<users.length;i++){
   const ws=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/realtime',{headers:{Authorization:'Bearer '+tokens[i],Origin:'https://market.example.invalid'}});sockets.push(ws);
   ws.on('message',data=>events[i].push(JSON.parse(data)));await until(()=>events[i].some(e=>e.type==='ready'));
  }
  await transaction(async db=>{
   await db.query("INSERT INTO messages(sender_id,recipient_id,content) VALUES($1,$2,'隔离正文不应推送')",users.slice(0,2));
   await pause(35);assert.equal(events[1].filter(e=>e.type==='change').length,0,'no delivery before commit');
  });
  await until(()=>events[0].some(e=>e.kind==='chat') && events[1].some(e=>e.kind==='chat'));
  assert.equal(events[2].filter(e=>e.type==='change').length,0);assert.ok(!JSON.stringify(events).includes('隔离正文'));
  const before=events[1].length;
  await assert.rejects(transaction(async db=>{await db.query("INSERT INTO messages(sender_id,recipient_id,content) VALUES($1,$2,'rollback')",users.slice(0,2));throw Error('rollback');}),/rollback/);
  await pause(40);assert.equal(events[1].length,before);
  await pool.query('UPDATE messages SET read_at=now() WHERE recipient_id=$1',[users[1]]);await until(()=>events[1].some(e=>e.kind==='inbox'));
  const goodId=randomUUID();await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'实时订单测试','其他',100,1,'[\"https://test/images/realtime.jpg\"]')",[goodId,users[1]]);
  const buyer=await acceptLegalFixture(pool,{id:users[0],nickname:'隔离实时测试'}),placed=await checkout(buyer,{goodId,expectedPriceMinor:100},randomUUID());
  await cancel(buyer,placed.order.id);await until(()=>events[0].some(e=>e.kind==='orders'));
  await pause(40);assert.equal(events[1].some(e=>e.kind==='orders'),false,'unpaid cancellation is silent for seller');
  assert.equal(events[2].filter(e=>e.type==='change').length,0);
  const closed=once(sockets[1],'close');await pool.query('DELETE FROM sessions WHERE user_id=$1',[users[1]]);await closed;
  const invalid=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/realtime',{headers:{Authorization:'Bearer '+tokens[1]}});
  assert.match((await new Promise(r=>invalid.once('error',r))).message,/401/);
 }finally{for(const ws of sockets)ws.terminate();await rt.stop();if(server.listening)await new Promise(r=>server.close(r));await pool.end();}
});
