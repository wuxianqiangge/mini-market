import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter,once} from 'node:events';
import {createRealtime} from '../../server/src/realtime.js';
import WebSocket from '../../server/node_modules/ws/wrapper.mjs';

async function fixture(t,options={}){
 const listener=new EventEmitter();listener.connect=async()=>{};listener.query=async()=>{};listener.end=async()=>{};
 const server=http.createServer();
 const rt=createRealtime({server,createListener:()=>listener,authenticate:async req=>{if(req.headers.authorization!=='Bearer valid')throw Object.assign(Error('unauthorized'),{status:401});return {id:'user-a'};},...options});
 await rt.start();server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{await rt.stop();await new Promise(r=>server.close(r));});
 return {rt,listener,url:'ws://127.0.0.1:'+server.address().port+'/api/realtime'};
}
const incoming=ws=>new Promise((resolve,reject)=>{ws.once('message',b=>resolve(JSON.parse(b)));ws.once('error',reject);});
test('upgrade rejects missing authentication and secrets in the URL',async t=>{
 const {url}=await fixture(t);
 for(const suffix of ['', '?token=valid']){
  const socket=new WebSocket(url+suffix);const error=await new Promise(r=>socket.once('error',r));assert.match(error.message,/401|400/);
 }
});
test('committed hints only reach their authenticated user and contain no supplied content',async t=>{
 const {rt,listener,url}=await fixture(t);const ws=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});
 assert.equal((await incoming(ws)).type,'ready');
 let received=0;ws.on('message',()=>received++);
 listener.emit('notification',{channel:'market_realtime',payload:JSON.stringify({userId:'other',kind:'chat',content:'private'})});
 const next=incoming(ws);listener.emit('notification',{channel:'market_realtime',payload:JSON.stringify({userId:'user-a',kind:'chat',peerId:'peer',content:'private'})});
 const hint=await next;assert.equal(hint.type,'change');assert.equal(hint.kind,'chat');assert.equal(hint.content,undefined);assert.equal(hint.userId,undefined);assert.equal(received,1);assert.equal(rt.status().connections,1);
});
test('connection cap, account revocation and listener failure close realtime safely',async t=>{
 const {rt,listener,url}=await fixture(t,{maxConnections:1});const ws=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});await incoming(ws);
 const extra=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});assert.match((await new Promise(r=>extra.once('error',r))).message,/503/);
 const closed=once(ws,'close');listener.emit('notification',{channel:'market_realtime',payload:JSON.stringify({userId:'user-a',kind:'revoke'})});await closed;
 const ws2=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});await incoming(ws2);const close2=once(ws2,'close');listener.emit('error',Error('lost database'));await close2;assert.equal(rt.status().listening,false);
});

test('revocation during upgrade never yields a ready event or business hints',async t=>{
 let checks=0;const {url}=await fixture(t,{authenticate:async()=>{if(++checks>1)throw Error('revoked');return {id:'user-a'};}});
 const ws=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});let messages=0;ws.on('message',()=>messages++);await once(ws,'close');assert.equal(checks,2);assert.equal(messages,0);
});

test('authenticated clients cannot submit business commands over the receive-only transport',async t=>{
 const {url}=await fixture(t);const ws=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});await incoming(ws);
 const closed=once(ws,'close');ws.send(JSON.stringify({action:'pay',userId:'other'}));await closed;
});

test('per-user cap and periodic reauthentication bound idle connections',async t=>{
 const {url}=await fixture(t,{maxPerUser:1,heartbeatMs:20,maxAgeMs:60});
 const ws=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});await incoming(ws);
 const extra=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});assert.match((await new Promise(r=>extra.once('error',r))).message,/429/);
 await once(ws,'close');
});

test('WeChat DevTools same-site Origin is accepted only when explicitly configured and still requires authentication',async t=>{
 const {url}=await fixture(t,{allowedOrigins:['https://market.example.invalid']});
 const good=new WebSocket(url,{headers:{Authorization:'Bearer valid',Origin:'https://market.example.invalid'}});assert.equal((await incoming(good)).type,'ready');
 for(const origin of ['https://market.example.invalid.evil.test','https://evil.test']){
  const bad=new WebSocket(url,{headers:{Authorization:'Bearer valid',Origin:origin}});assert.match((await new Promise(r=>bad.once('error',r))).message,/403/);
 }
 const anonymous=new WebSocket(url,{headers:{Origin:'https://market.example.invalid'}});assert.match((await new Promise(r=>anonymous.once('error',r))).message,/401/);
});
