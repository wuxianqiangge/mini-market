const test=require('node:test');
const assert=require('node:assert/strict');
const {createRealtimeSync}=require('../utils/realtimeSync');
const flush=()=>new Promise(r=>setImmediate(r));
function harness(){
 const tasks=new Map(),sockets=[],events=[],states=[];let seq=0;
 const timers={setTimeout(fn,delay){tasks.set(++seq,{fn,delay});return seq;},clearTimeout(id){tasks.delete(id);}};
 const sync=createRealtimeSync({timers,random:()=>0,connect:async()=>{const cb={};const socket={close(){cb.close?.({code:1000});},onOpen(fn){cb.open=fn;},onClose(fn){cb.close=fn;},onError(fn){cb.error=fn;},onMessage(fn){cb.message=fn;}};sockets.push({socket,cb});return socket;},onChange:e=>events.push(e),onState:state=>states.push(state)});
 return {sync,tasks,sockets,events,states,fire(delay){const entry=[...tasks].find(([,t])=>t.delay===delay);assert.ok(entry,'timer '+delay);tasks.delete(entry[0]);entry[1].fn();}};
}
test('foreground reuses one socket; hiding suppresses old callbacks and clears retry timers',async()=>{
 const h=harness();h.sync.start();h.sync.start();await flush();assert.equal(h.sockets.length,1);
 h.sockets[0].cb.open();h.sockets[0].cb.message({data:'{"type":"ready"}'});assert.equal(h.sync.isConnected(),true);
 const before=h.events.length;h.sync.stop();h.sockets[0].cb.message({data:'{"type":"change","kind":"chat"}'});assert.equal(h.events.length,before);assert.equal(h.tasks.size,0);assert.equal(h.sync.isConnected(),false);
});
test('change bursts coalesce; disconnect backs off and reconnection announces a resync',async()=>{
 const h=harness();h.sync.start();await flush();const first=h.sockets[0];first.cb.open();first.cb.message({data:'{"type":"ready"}'});
 assert.equal(h.events[0].kind,'resync');
 first.cb.message({data:'{"type":"change","kind":"chat","peerId":"a"}'});first.cb.message({data:'{"type":"change","kind":"orders"}'});
 h.fire(250);assert.equal(h.events.length,2);assert.equal(h.events[1].kind,'all');
 first.cb.close({code:1006});assert.equal(h.sync.isConnected(),false);h.fire(1000);await flush();assert.equal(h.sockets.length,2);
 h.sockets[1].cb.open();h.sockets[1].cb.message({data:'{"type":"ready"}'});assert.equal(h.events.at(-1).kind,'resync');h.sync.stop();
});

test('missed heartbeat reconnects, and a network change cannot leave duplicate connecting sockets',async()=>{
 const h=harness();h.sync.start();await flush();h.sockets[0].cb.message({data:'{"type":"ready"}'});
 h.fire(75000);assert.equal(h.sync.isConnected(),false);h.fire(1000);await flush();assert.equal(h.sockets.length,2);
 h.sync.networkChanged(true);await flush();assert.equal(h.sockets.length,3);
 const before=h.events.length;h.sockets[1].cb.message({data:'{"type":"ready"}'});assert.equal(h.events.length,before);
 h.sockets[2].cb.message({data:'{"type":"ready"}'});assert.equal(h.sync.isConnected(),true);h.sync.stop();assert.equal(h.tasks.size,0);
});

test('SDK task-not-found close failure is handled without interrupting reconnect',async()=>{
 const h=harness();h.sync.start();await flush();let unhandled=0;
 h.sockets[0].socket.close=options=>{if(options.fail)options.fail({errMsg:'closeSocket:fail task not found'});else unhandled++;};
 h.sockets[0].cb.error({errMsg:'connectSocket:fail url not in domain list'});
 assert.equal(unhandled,0);h.fire(1000);await flush();assert.equal(h.sockets.length,2);h.sync.stop();
});

test('a synchronous SDK close failure cannot prevent retry or foreground cleanup',async()=>{
 const h=harness();h.sync.start();await flush();h.sockets[0].socket.close=()=>{throw Error('task not found');};
 assert.doesNotThrow(()=>h.sockets[0].cb.error({errMsg:'socket failed'}));h.fire(1000);await flush();assert.equal(h.sockets.length,2);
 h.sockets[1].socket.close=()=>{throw Error('task not found');};assert.doesNotThrow(()=>h.sync.stop());assert.equal(h.tasks.size,0);
});

test('retention reset survives coalescing with unrelated realtime hints',async()=>{
 const h=harness();h.sync.start();await flush();const first=h.sockets[0];first.cb.message({data:'{"type":"ready"}'});first.cb.message({data:'{"type":"change","kind":"chat","reset":true}'});first.cb.message({data:'{"type":"change","kind":"orders"}'});h.fire(250);assert.deepEqual(h.events.at(-1),{kind:'all',reset:true});h.sync.stop();
});
