const test = require('node:test');
const assert = require('node:assert/strict');
let sync;
try { sync = require('../utils/messageSync'); } catch {}
test('merges bigint message IDs without duplicates or precision loss', () => {
  assert.ok(sync, 'messageSync implementation exists');
  const items = sync.mergeMessages([{ id: '9007199254740993', content: 'a' }], [{ id: '9007199254740992', content: 'b' }, { id: '9007199254740993', content: 'updated' }]);
  assert.deepEqual(items.map(x => [x.id, x.content]), [['9007199254740992', 'b'], ['9007199254740993', 'updated']]);
});
test('poller avoids overlapping calls and ignores results after hiding', async () => {
  assert.ok(sync, 'messageSync implementation exists');
  let finish; let calls = 0; let applied = 0; const timers = [];
  const poller = sync.createPoller(() => { calls++; return new Promise(resolve => { finish = resolve; }); }, () => { applied++; }, 5000, { setTimeout: fn => { timers.push(fn); return 1; }, clearTimeout() {} });
  poller.start(); poller.start();
  assert.equal(calls, 1);
  poller.stop(); finish('old'); await Promise.resolve(); await Promise.resolve();
  assert.equal(applied, 0); assert.equal(timers.length, 0);
  poller.start(); assert.equal(calls, 2); finish('new'); await Promise.resolve(); await Promise.resolve();
  assert.equal(applied, 1); poller.stop();
});
test('poller recovers from request failure on the next interval', async () => {
  assert.ok(sync, 'messageSync implementation exists');
  let calls = 0; let applied = 0; const timers = [];
  const poller = sync.createPoller(async () => { if (++calls === 1) throw new Error('offline'); return 'ok'; }, () => { applied++; }, 5000, { setTimeout: fn => { timers.push(fn); return 1; }, clearTimeout() {} });
  poller.start(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(timers.length, 1); timers.shift()();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(applied, 1); poller.stop();
});

test('push wakeups merge while HTTP is busy and dynamic intervals switch after reconnect',async()=>{
 let complete,calls=0,online=false;const tasks=new Map();let id=0;
 const timers={setTimeout(fn,delay){tasks.set(++id,{fn,delay});return id;},clearTimeout(id){tasks.delete(id);}};
 const poller=sync.createPoller(()=>{calls++;return new Promise(r=>complete=r);},()=>{},()=>online?120000:30000,timers);
 poller.start();poller.wake();poller.wake();assert.equal(calls,1);complete({});await new Promise(r=>setImmediate(r));
 const [key,task]=[...tasks][0];assert.equal(task.delay,0);tasks.delete(key);task.fn();assert.equal(calls,2);
 online=true;complete({});await new Promise(r=>setImmediate(r));assert.equal([...tasks.values()][0].delay,120000);poller.stop();assert.equal(tasks.size,0);
});
test('poller failures back off to two minutes, reset after success and leave no hidden timer',async()=>{
 const tasks=new Map();let id=0,fail=true,finish;
 const timers={setTimeout(fn,delay){tasks.set(++id,{fn,delay});return id;},clearTimeout(key){tasks.delete(key);}};
 const poller=sync.createPoller(async()=>{if(fail)throw Error('offline');return 'ok';},()=>{},5000,timers);
 const flush=()=>new Promise(r=>setImmediate(r));
 poller.start();await flush();
 for(const expected of [10000,20000,40000,80000,120000]){const [key,task]=[...tasks][0];assert.equal(task.delay,expected);tasks.delete(key);task.fn();await flush();}
 fail=false;const [key,task]=[...tasks][0];tasks.delete(key);task.fn();await flush();assert.equal([...tasks.values()][0].delay,5000);poller.stop();assert.equal(tasks.size,0);
 const hidden=sync.createPoller(()=>new Promise((resolve,reject)=>{finish=reject;}),()=>{},5000,timers);hidden.start();hidden.stop();finish(Error('late'));await flush();assert.equal(tasks.size,0);
});
