import test from 'node:test';
import assert from 'node:assert/strict';
let createMessaging;
try { ({ createMessaging } = await import('../../server/src/messaging.js')); } catch {}
const user = { id: 'self', nickname: 'me' };
test('system commission cards retain an explicit legacy-client prefix and structured safe display text',async()=>{
 const prefix='【系统提醒·委托悬赏】';const api=service(async()=>({rows:[{id:'1',sender_id:'peer',recipient_id:'self',message_kind:'commission_system',commission_id:'public-commission',content:prefix+'请双方沟通',created_at:new Date(0)}]}));
 const result=await api.conversationMessages(user,'peer',new URLSearchParams({after:'1'}));assert.equal(result.items[0].content,prefix+'请双方沟通');assert.equal(result.items[0].systemText,'请双方沟通');
});
function service(query) {
  const db = { query };
  return createMessaging({ pool: db, transaction: action => action(db), requireId: id => id, requireProfile() {}, fail: (message, status = 400) => { throw Object.assign(new Error(message), { status }); }, idempotent: async (db, user, kind, key, payload, action) => action() });
}
test('message content rejects 501 characters before writing', async () => {
  assert.ok(createMessaging, 'messaging implementation exists');
  const api = service(() => { throw new Error('unexpected database access'); });
  await assert.rejects(api.sendMessage(user, { userId: 'peer', content: 'a'.repeat(501) }, 'request-key'), /500/);
});
test('cursor is validated as a positive bounded bigint', async () => {
  assert.ok(createMessaging, 'messaging implementation exists');
  const api = service(() => { throw new Error('unexpected database access'); });
  for (const value of ['0', '-1', '1e2', '9223372036854775808']) {
    await assert.rejects(api.conversationMessages(user, 'peer', new URLSearchParams({ after: value })), /游标/);
  }
});
test('older page reverses into ascending order and uses an exact bigint continuation', async () => {
  assert.ok(createMessaging, 'messaging implementation exists');
  const rows = Array.from({ length: 21 }, (_, i) => ({ id: String(9007199254740995n - BigInt(i)), sender_id: 'peer', content: 'x', read_at: null, created_at: new Date(0) }));
  const api = service(async (sql, args) => {
    assert.match(sql, /id < \$3/); assert.equal(args[2], '9007199254740996'); return { rows };
  });
  const result = await api.conversationMessages(user, 'peer', new URLSearchParams({ before: '9007199254740996' }));
  assert.equal(result.items.length, 20); assert.equal(result.items[0].id, '9007199254740976'); assert.equal(result.nextCursor, '9007199254740976'); assert.equal(result.items.at(-1).from, 1);
});
test('read acknowledgement updates only received messages through the visible ID', async () => {
  assert.ok(createMessaging, 'messaging implementation exists');
  let updates = 0;
  const api = service(async (sql, args) => {
    if (sql.startsWith('SELECT')) return { rows: [{ id: '25' }] };
    assert.match(sql, /id<=\$3/); assert.deepEqual(args, ['peer', 'self', '25']); updates++; return { rowCount: 4 };
  });
  assert.equal(await api.readMessages(user, 'peer', '25'), true); assert.equal(updates, 1);
});
test('read acknowledgement rejects an ID outside this pair', async () => {
  assert.ok(createMessaging, 'messaging implementation exists');
  const api = service(async () => ({ rows: [] }));
  await assert.rejects(api.readMessages(user, 'peer', '25'), /消息/);
});
test('incremental pages keep ascending bigint order and return the last fetched ID', async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ id: String(9007199254740993n + BigInt(i)), sender_id: 'peer', content: 'x', read_at: null, created_at: new Date(0) }));
  const api = service(async (sql, args) => { assert.match(sql, /id > \$3/); assert.equal(args[2], '9007199254740992'); return { rows }; });
  const page = await api.conversationMessages(user, 'peer', new URLSearchParams({ after: '9007199254740992' }));
  assert.equal(page.items.length, 20); assert.equal(page.items[0].id, '9007199254740993'); assert.equal(page.nextCursor, '9007199254741012');
});
test('conversation summaries carry actual total unread and latest message without history', async () => {
  const api = service(async () => ({ rows: [{ peer: 'peer', latest_id: '9007199254740993', nickname: 'Peer', avatar: '', content: 'latest', created_at: new Date(1000), unread: '3', total_unread: '8' }] }));
  const page = await api.conversations(user);
  assert.equal(page.unread, 8); assert.equal(page.items[0].unread, 3); assert.deepEqual(page.items[0].latest, { id: '9007199254740993', content: 'latest', time: 1000 }); assert.equal(page.items[0].messages, undefined);
});
test('empty conversation page still returns total unread from the same query', async () => {
  const api = service(async () => ({ rows: [{ peer: null, total_unread: '8' }] }));
  const cursor=Buffer.from(JSON.stringify({p:0,id:'1'})).toString('base64url');
  assert.deepEqual(await api.conversations(user, new URLSearchParams({ cursor })), { items: [], unread: 8, nextCursor: null });
  await assert.rejects(api.conversations(user,new URLSearchParams({cursor:'1'})),/游标/);
});
test('send returns the persisted message and serializes writers before allocating an ID', async () => {
  const operations = []; let cached;
  const db = { query: async (sql, args) => {
    if (sql.includes('FROM users')) return { rows: [{ id: 'peer' }] };
    if (sql.includes('pg_advisory_xact_lock')) { operations.push('lock'); assert.equal(args[0], 'peer:self'); return { rows: [] }; }
    assert.deepEqual(args, ['self', 'peer', 'hello']); operations.push('insert'); return { rows: [{ id: '9007199254740993', sender_id: 'self', content: 'hello', read_at: null, created_at: new Date(1000) }] };
  } };
  const api = createMessaging({ pool: db, transaction: action => action(db), requireId: id => id, requireProfile() {}, fail(message) { throw new Error(message); }, idempotent: async (db, user, kind, key, payload, action) => { assert.equal(key, 'stable-key'); return cached || (cached = await action()); } });
  const first = await api.sendMessage(user, { userId: 'peer', content: ' hello ' }, 'stable-key');
  const retry = await api.sendMessage(user, { userId: 'peer', content: ' hello ' }, 'stable-key');
  assert.deepEqual(first, { id: '9007199254740993', from: 0, content: 'hello', read: false, time: 1000 }); assert.deepEqual(retry, first); assert.deepEqual(operations, ['lock', 'insert']);
});

test('expired message retry tombstones cannot resend or reveal removed content',async()=>{
 const api=createMessaging({pool:{},transaction:fn=>fn({}),requireId:id=>id,requireProfile(){},fail(message,status){throw Object.assign(new Error(message),{status});},idempotent:async()=>({expired:true})});
 await assert.rejects(api.sendMessage(user,{userId:'peer',content:'hello'},'stable-key'),e=>e.status===410);
});

test('authoritative chat page includes retained floor from the same snapshot, including empty pairs',async()=>{
 let empty=false;const api=service(async sql=>{assert.match(sql,/oldest_retained_id/);assert.match(sql,/LEFT JOIN/);return {rows:empty?[{id:null,oldest_retained_id:null}]:[{id:'40',sender_id:'peer',content:'new',created_at:new Date(1000),oldest_retained_id:'5'}]};});
 const page=await api.conversationMessages(user,'peer');assert.equal(page.oldestRetainedId,'5');assert.equal(page.items.length,1);empty=true;const none=await api.conversationMessages(user,'peer');assert.deepEqual(none.items,[]);assert.equal(none.oldestRetainedId,null);
});
