import {WebSocketServer,WebSocket} from 'ws';

// This transport never reads business records or accepts business mutations.
export function createRealtime({server,authenticate,createListener,rateLimit=()=>{},onInternalEvent=()=>{},allowedOrigins=[],maxConnections=1000,maxPerUser=2,heartbeatMs=30000,maxAgeMs=300000}){
 const wss=new WebSocketServer({noServer:true,maxPayload:1024,perMessageDeflate:false});
 const users=new Map();let listener,retry,heartbeat,stopped=true,listening=false,pending=0,failures=0;
 const status=()=>({enabled:!stopped,listening,connections:wss.clients.size,pending,maxConnections,maxPerUser});
 function closeAll(code=1012){for(const ws of wss.clients){ws.close(code,'Reconnect');ws.terminate();}}
 function send(ws,data){
  if(ws.readyState!==WebSocket.OPEN || !ws.authorized)return;
  if(ws.bufferedAmount>16384){ws.terminate();return;}
  ws.send(JSON.stringify(data),error=>{if(error)ws.terminate();});
 }
 function notification(message){
  if(message.channel!=='market_realtime')return;
  let event;try{event=JSON.parse(message.payload);}catch{return;}
  if(!event || typeof event!=='object')return;
  onInternalEvent(event);
  if(typeof event.userId!=='string')return;
  const targets=users.get(event.userId);if(!targets)return;
  if(event.kind==='revoke'){for(const ws of targets){ws.close(4001,'Session changed');ws.terminate();}return;}
  if(!['chat','orders','inbox'].includes(event.kind))return;
  for(const ws of targets)send(ws,{type:'change',kind:event.kind,...(event.reset===true?{reset:true}:{}),...(typeof event.peerId==='string'?{peerId:event.peerId}:{}),...(typeof event.orderId==='string'?{orderId:event.orderId}:{})});
 }
 async function listen(){
  if(stopped)return;
  const client=createListener();listener=client;let failed=false;
  const lost=()=>{
   if(failed || listener!==client)return;failed=true;listening=false;listener=null;
   closeAll();client.end().catch(()=>{});
   if(!stopped){retry=setTimeout(listen,Math.min(30000,1000*2**Math.min(failures++,5)));retry.unref?.();}
  };
  client.on('notification',notification);client.on('error',lost);client.on('end',lost);
  try{await client.connect();await client.query('LISTEN market_realtime');if(stopped || listener!==client){await client.end();return;}listening=true;failures=0;}
  catch{lost();}
 }
 function reject(socket,code){socket.end(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,()=>socket.destroy());}
 async function upgrade(req,socket,head){
  socket.on('error',()=>{});
  if(req.url!=='/api/realtime')return reject(socket,400);
  if(stopped || !listening || wss.clients.size+pending>=maxConnections || pending>=32)return reject(socket,503);
  const origin=req.headers.origin;
  if(origin && !allowedOrigins.includes(origin) && origin!=='https://servicewechat.com' && !origin.startsWith('https://servicewechat.com/'))return reject(socket,403);
  pending++;socket.setTimeout(10000,()=>socket.destroy());
  try{
   rateLimit('realtime-ip:'+(req.headers['x-real-ip'] || socket.remoteAddress),30);
   const user=await authenticate(req);
   if(stopped || !listening || socket.destroyed)return reject(socket,503);
   if(user.closed_at)return reject(socket,403);
   rateLimit('realtime-user:'+user.id,20);
   if(wss.clients.size>=maxConnections)return reject(socket,503);
   if((users.get(user.id)?.size || 0)>=maxPerUser)return reject(socket,429);
   socket.setTimeout(0);
   wss.handleUpgrade(req,socket,head,async ws=>{
    const group=users.get(user.id) || new Set();group.add(ws);users.set(user.id,group);
    ws.born=Date.now();ws.alive=true;
    ws.on('error',()=>{});ws.on('pong',()=>{ws.alive=true;});
    // Clients only receive hints. Even a valid user cannot select subscriptions or write orders here.
    ws.on('message',()=>{ws.close(1008,'Receive only');ws.terminate();});
    ws.on('close',()=>{group.delete(ws);if(!group.size)users.delete(user.id);});
    // Register before the second check: a revocation between the initial SELECT
    // and upgrade must either close this socket or fail this fresh SELECT.
    try{await authenticate(req);if(ws.readyState!==WebSocket.OPEN)return;ws.authorized=true;send(ws,{type:'ready',heartbeatMs});}
    catch{ws.terminate();}
   });
  }catch(error){reject(socket,error.status===401?401:error.status===429?429:403);}
  finally{pending--;}
 }
 return {
  status,
  async start(){
   if(!stopped)return;stopped=false;server.on('upgrade',upgrade);await listen();
   heartbeat=setInterval(()=>{for(const ws of wss.clients){
    if(!ws.alive || Date.now()-ws.born>maxAgeMs){ws.terminate();continue;}
    ws.alive=false;ws.ping();send(ws,{type:'heartbeat'});
   }},heartbeatMs);heartbeat.unref?.();
  },
  async stop(){
   stopped=true;listening=false;clearTimeout(retry);clearInterval(heartbeat);server.off('upgrade',upgrade);closeAll();
   const client=listener;listener=null;if(client)await client.end().catch(()=>{});
  },
 };
}
