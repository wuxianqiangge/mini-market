const mockIdentity = require('./offline-identity.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readdir, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const base = 'https://example.test';
const filename = mockIdentity.sampleId(1)+'.jpg';

test('exhausted upload quota is rejected before image conversion', async () => {
  const { createImageUploader } = await import('../server/src/images.js');
  for (const quota of [{ total: 0, daily: 40 }, { total: 100 * 1024 * 1024, daily: 0 }]) {
    let encoded = false;
    const uploader = createImageUploader({ transaction: action => action({ query: async () => ({ rows: [quota] }) }), encode: async () => { encoded = true; throw new Error('must not encode'); } });
    await assert.rejects(uploader({ id: 'owner' }, Buffer.from('input')), /配额/);
    assert.equal(encoded, false);
  }
});

test('known image variants are emitted only when the immutable file exists, old URLs keep their original', async () => {
  const { loadImageViews } = await import('../server/src/imageViews.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-view-'));
  try {
    const list = filename.replace('.jpg', '-list.jpg');
    await writeFile(path.join(directory, list), 'image');
    let queries = 0;
    const db = { async query(sql, values) { queries++; assert.deepEqual(values[0], [filename]); return { rows: [{ filename, list_filename: list, avatar_filename: filename.replace('.jpg', '-avatar.jpg') }] }; } };
    const url = `${base}/images/${filename}`;
    const views = await loadImageViews(db, [url, url, '/static/avatar1.png', `${base}/images/../../secret`], { directory, publicBaseUrl: base });
    assert.equal(queries, 1);
    assert.deepEqual(views.get(url), { detailUrl: url, listUrl: `${base}/images/${list}`, avatarUrl: url });
    assert.deepEqual(views.get('/static/avatar1.png'), { detailUrl: '/static/avatar1.png', listUrl: '/static/avatar1.png', avatarUrl: '/static/avatar1.png' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('upload records all three files and charges their aggregate bytes under the owner lock', async () => {
  const { createImageUploader } = await import('../server/src/images.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-upload-'));
  try {
    const calls = [];
    const db = { async query(sql, values) { calls.push({ sql, values }); if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'owner' }] }; return { rows: [{ total: 0, daily: 0 }] }; } };
    const uploader = createImageUploader({ directory, publicBaseUrl: base, transaction: action => action(db), encode: async () => ({ detail: Buffer.alloc(20), list: Buffer.alloc(10), avatar: Buffer.alloc(5) }), freeSpace: async () => 10e9 });
    const result = await uploader({ id: 'owner' }, Buffer.from('input'));
    assert.equal(result.bytes, 20);
    assert.match(result.listUrl, /-list\.jpg$/);
    assert.match(result.avatarUrl, /-avatar\.jpg$/);
    assert.equal((await readdir(directory)).length, 3);
    const insert = calls.find(call => call.sql.startsWith('INSERT INTO images'));
    assert.equal(insert.values[1], 'owner');
    assert.deepEqual([insert.values[3], insert.values[5], insert.values[7]], [20, 10, 5]);
    assert.match(calls.find(call => call.sql.includes('sum(')).sql, /list_bytes/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a database failure after writing removes every new variant', async () => {
  const { createImageUploader } = await import('../server/src/images.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-rollback-'));
  try {
    const db = { async query(sql) { if (sql.startsWith('INSERT')) throw new Error('database unavailable'); return { rows: [{ id: 'owner', total: 0, daily: 0 }] }; } };
    const uploader = createImageUploader({ directory, publicBaseUrl: base, transaction: action => action(db), encode: async () => ({ detail: Buffer.alloc(20), list: Buffer.alloc(10), avatar: Buffer.alloc(5) }), freeSpace: async () => 10e9 });
    await assert.rejects(uploader({ id: 'owner' }, Buffer.from('input')), /database unavailable/);
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('aggregate quota rejects before creating any files', async () => {
  const { createImageUploader } = await import('../server/src/images.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-quota-'));
  try {
    const db = { async query() { return { rows: [{ id: 'owner', total: 100 * 1024 * 1024 - 25, daily: 0 }] }; } };
    const uploader = createImageUploader({ directory, publicBaseUrl: base, transaction: action => action(db), encode: async () => ({ detail: Buffer.alloc(20), list: Buffer.alloc(10), avatar: Buffer.alloc(5) }), freeSpace: async () => 10e9 });
    await assert.rejects(uploader({ id: 'owner' }, Buffer.from('input')), /配额/);
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('bounded legacy backfill preserves original filename and content while adding only missing variants', async () => {
  const { createImageBackfill } = await import('../server/src/imageMaintenance.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-backfill-'));
  try {
    await writeFile(path.join(directory, filename), 'legacy-content');
    const row = { id: 'legacy', user_id: 'owner', filename, bytes: 14, list_filename: null, avatar_filename: null };
    let updated;
    const pool = { async query(sql, values) { assert.equal(values[0], 2); return { rows: [row] }; } };
    const db = { async query(sql, values) {
      if (sql.startsWith('UPDATE images')) { updated = values; return { rows: [] }; }
      if (sql.includes('sum(')) return { rows: [{ total: 14 }] };
      return { rows: [row] };
    } };
    const backfill = createImageBackfill({ pool, transaction: action => action(db), directory, encode: async input => { assert.equal(input.toString(), 'legacy-content'); return { detail: Buffer.from('replacement'), list: Buffer.alloc(5), avatar: Buffer.alloc(3) }; }, freeSpace: async () => 10e9 });
    assert.deepEqual(await backfill({ limit: 2 }), { processed: 1, updated: 1, failed: 0, errors: [] });
    const { readFile } = require('node:fs/promises');
    assert.equal((await readFile(path.join(directory, filename))).toString(), 'legacy-content');
    assert.equal((await readdir(directory)).length, 3);
    assert.equal(updated[0], 'legacy');
    assert.match(updated[1], /-list\.jpg$/);
    assert.match(updated[3], /-avatar\.jpg$/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('backfill database failure removes new files and preserves the legacy original', async () => {
  const { createImageBackfill } = await import('../server/src/imageMaintenance.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-backfill-failure-'));
  try {
    await writeFile(path.join(directory, filename), 'legacy');
    const row = { id: 'legacy', user_id: 'owner', filename, list_filename: null, avatar_filename: null };
    const pool = { async query() { return { rows: [row] }; } };
    const db = { async query(sql) { if (sql.startsWith('UPDATE images')) throw new Error('database unavailable'); return { rows: [{ ...row, total: 6 }] }; } };
    const backfill = createImageBackfill({ pool, transaction: action => action(db), directory, encode: async () => ({ detail: Buffer.alloc(6), list: Buffer.alloc(5), avatar: Buffer.alloc(3) }), freeSpace: async () => 10e9 });
    const result = await backfill();
    assert.equal(result.updated, 0);
    assert.equal(result.failed, 1);
    assert.match(result.errors[0].error, /database unavailable/);
    assert.deepEqual(await readdir(directory), [filename]);
    await assert.rejects(backfill({ limit: 21 }), /1–20/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('exclusive file collisions never remove a pre-existing immutable file', async () => {
  const { writeImageFile, removeImageFiles } = await import('../server/src/images.js');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-collision-'));
  try {
    const destination = path.join(directory, filename);
    await writeFile(destination, 'existing-image');
    const created = [];
    await assert.rejects(writeImageFile(destination, Buffer.from('replacement'), created), { code: 'EEXIST' });
    await removeImageFiles(created);
    const { readFile } = require('node:fs/promises');
    assert.equal((await readFile(destination)).toString(), 'existing-image');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
