const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
let createUnreadSync;
try { ({ createUnreadSync } = require('../utils/unreadSync')); } catch {}
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(loadConversations) {
  const scheduled = new Map(); let id = 0; const changes = [];
  let route = 'pages/home/index';
  const timers = { setTimeout(fn, delay) { scheduled.set(++id, { fn, delay }); return id; }, clearTimeout(key) { scheduled.delete(key); } };
  const sync = createUnreadSync({ getMarket: () => ({ isServer: true, loadConversations }), getRoute: () => route, setUnread: unread => changes.push(unread), timers });
  return { sync, changes, scheduled, route(value) { route = value; }, async tick() { const [key, timer] = scheduled.entries().next().value; scheduled.delete(key); timer.fn(); await flush(); } };
}
test('global unread polls immediately then every thirty seconds, and pauses while hidden', async () => {
  assert.ok(createUnreadSync, 'unread sync implementation exists');
  let calls = 0; const h = harness(async () => ({ unread: ++calls }));
  h.sync.start(); await flush(); assert.deepEqual(h.changes, [1]); assert.equal([...h.scheduled.values()][0].delay, 30000);
  await h.tick(); assert.deepEqual(h.changes, [1, 2]);
  h.sync.stop(); assert.equal(h.scheduled.size, 0);
  h.sync.start(); await flush(); assert.deepEqual(h.changes, [1, 2, 3]); h.sync.stop();
});
test('global polling yields to chat and message pages then resumes elsewhere', async () => {
  assert.ok(createUnreadSync, 'unread sync implementation exists');
  let calls = 0; const h = harness(async () => { calls++; return { unread: 5 }; });
  h.route('pages/chat/index'); h.sync.start(); await flush(); assert.equal(calls, 0);
  h.route('pages/message/index'); await h.tick(); assert.equal(calls, 0);
  h.route('pages/orders/index'); await h.tick(); assert.equal(calls, 1); assert.deepEqual(h.changes, [5]); h.sync.stop();
});
test('hidden in-flight unread request produces no UI update and cannot overlap', async () => {
  assert.ok(createUnreadSync, 'unread sync implementation exists');
  let resolve; let calls = 0; const h = harness(() => { calls++; return new Promise(done => { resolve = done; }); });
  h.sync.start(); h.sync.start(); assert.equal(calls, 1); h.sync.stop();
  resolve({ unread: 9 }); await flush(); assert.deepEqual(h.changes, []); assert.equal(h.scheduled.size, 0);
});
test('unread connection failures silently retry and recover', async () => {
  assert.ok(createUnreadSync, 'unread sync implementation exists');
  let calls = 0; const h = harness(async () => { if (++calls === 1) throw new Error('offline'); return { unread: 7 }; });
  h.sync.start(); await flush(); assert.deepEqual(h.changes, []); await h.tick(); assert.deepEqual(h.changes, [7]); h.sync.stop();
});
test('App lazily loads market on show and leaves demo mode polling inactive', () => {
  let definition; let marketLoads = 0;
  const source = fs.readFileSync(require.resolve('../app.js'), 'utf8').replace("import createBus from './utils/eventBus';", 'const createBus = () => ({ emit() {} });');
  vm.runInNewContext(source, { App: value => { definition = value; }, require(module) { assert.equal(module, './utils/market'); marketLoads++; return { isServer: false }; } });
  assert.equal(marketLoads, 0); definition.onLaunch(); assert.equal(marketLoads, 0);
  assert.equal(typeof definition.onShow, 'function'); definition.onShow({ path: 'pages/home/index' }); assert.equal(marketLoads, 1); assert.equal(definition.unreadSync, undefined);
});
test('App updates its event bus on ordinary pages and suppresses results after app hide', async () => {
  const scheduled = new Map(); let timerId = 0; let resolve; let calls = 0; let definition; const events = [];
  const timers = { setTimeout(fn) { scheduled.set(++timerId, fn); return timerId; }, clearTimeout(id) { scheduled.delete(id); } };
  let pages = [];
  const source = fs.readFileSync(require.resolve('../app.js'), 'utf8').replace("import createBus from './utils/eventBus';", 'const createBus = () => ({ emit: (name, value) => capture(name, value) });');
  vm.runInNewContext(source, { capture: (...event) => events.push(event), getCurrentPages: () => pages, App: value => { definition = value; }, require(module) {
    if (module === './utils/market') return { isServer: true, hasSession:()=>true,hasAcceptedLegal:()=>true, loadConversations: () => { calls++; return new Promise(done => { resolve = done; }); } };
    assert.equal(module, './utils/unreadSync'); return { createUnreadSync: options => createUnreadSync({ ...options, timers }) };
  } });
  definition.onLaunch(); definition.onShow({ path: 'pages/chat/index' }); await flush(); assert.equal(calls, 0);
  definition.onHide(); pages = [{ route: 'pages/home/index' }]; definition.onShow({ path: 'pages/chat/index' }); assert.equal(calls, 1);
  resolve({ unread: 6 }); await flush(); assert.equal(definition.globalData.unreadNum, 6); assert.deepEqual(events, [['unread-num-change', 6]]);
  const [id, next] = scheduled.entries().next().value; scheduled.delete(id); next(); assert.equal(calls, 2);
  definition.onHide(); resolve({ unread: 9 }); await flush(); assert.equal(definition.globalData.unreadNum, 6); assert.equal(events.length, 1); assert.equal(scheduled.size, 0);
});
