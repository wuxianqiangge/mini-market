// App owns this object; pages subscribe to its events without creating sockets.
function createRealtimeSync({connect,onChange,onState=()=>{},timers={setTimeout,clearTimeout},random=Math.random}){
 let active=false,connected=false,generation=0,attempt=0,task,retry,watchdog,batch,pending;
 function close(socket,reason){
  if(!socket)return;
  // WeChat may return a SocketTask even when domain validation has rejected it.
  // Its close can fail asynchronously or throw; neither may break retry/cleanup.
  try{socket.close({code:1000,reason,success(){},fail(){}});}catch{}
 }
 function state(value){if(connected===value)return;connected=value;onState(value);}
 function cancel(){for(const timer of [retry,watchdog,batch])timers.clearTimeout(timer);retry=watchdog=batch=null;pending=null;}
 function armWatchdog(version){timers.clearTimeout(watchdog);watchdog=timers.setTimeout(()=>{if(active && version===generation)lost(version);},75000);}
 function lost(version){
  if(!active || version!==generation)return;
  generation++;state(false);cancel();const old=task;task=null;close(old,'Reconnect');
  const wait=Math.min(30000,1000*2**Math.min(attempt++,5));
  retry=timers.setTimeout(open,wait+Math.floor(random()*wait*.3));
 }
 async function open(){
  if(!active)return;const version=++generation;
  try{
   const socket=await connect();if(!active || version!==generation){close(socket,'Inactive');return;}task=socket;
   armWatchdog(version);
   socket.onOpen(()=>{if(active && version===generation)armWatchdog(version);});
   socket.onError(()=>lost(version));socket.onClose(()=>lost(version));
   socket.onMessage(message=>{
    if(!active || version!==generation || typeof message.data!=='string' || message.data.length>1024)return;
    let event;try{event=JSON.parse(message.data);}catch{return;}
    if(event.type==='ready'){armWatchdog(version);attempt=0;state(true);onChange({kind:'resync'});return;}
    if(event.type==='heartbeat'){armWatchdog(version);return;}
    if(!connected || event.type!=='change' || !['chat','orders','inbox'].includes(event.kind))return;
    if(pending)pending={kind:'all',...(pending.reset || event.reset===true?{reset:true}:{})};else pending={kind:event.kind,peerId:event.peerId,orderId:event.orderId,...(event.reset===true?{reset:true}:{})};
    if(!batch)batch=timers.setTimeout(()=>{batch=null;const change=pending;pending=null;if(active && version===generation)onChange(change);},250);
   });
  }catch{lost(version);}
 }
 return {
  start(){if(active)return;active=true;attempt=0;open();},
  stop(){active=false;generation++;cancel();state(false);const old=task;task=null;close(old,'Background');},
  networkChanged(online){if(!active)return;if(!online){lost(generation);return;}if(!connected){generation++;cancel();const old=task;task=null;close(old,'Network changed');attempt=0;open();}},
  isConnected:()=>connected,
 };
}
module.exports={createRealtimeSync};
