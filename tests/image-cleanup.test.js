const mockIdentity = require('./offline-identity.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readdir, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const filename = mockIdentity.sampleId(1)+'.jpg';
const row = () => ({ id: 'image-id', user_id: 'owner', filename, list_filename: filename.replace('.jpg', '-list.jpg'), avatar_filename: filename.replace('.jpg', '-avatar.jpg') });

async function infrastructure({ referenced = false, rollback = false, unlinkFailure = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'image-cleanup-'));
  const image = row();
  for (const name of [image.filename, image.list_filename, image.avatar_filename]) await writeFile(path.join(directory, name), 'image');
  const jobs = []; const calls = []; let committed = false; let deleted = false;
  const pool = { async query(sql, values) {
    calls.push({ sql, values });
    if (sql.includes('FROM images')) return { rows: deleted ? [] : [image] };
    return { rows: jobs.filter(job => !job.completed_at).map(job => ({ id: job.id })) };
  } };
  const db = { async query(sql, values) {
    calls.push({ sql, values });
    if (sql.includes('FROM users') && sql.includes('FOR NO KEY UPDATE')) return { rows: [{ id: 'owner' }] };
    if (sql.includes('FROM images') && sql.includes('FOR UPDATE')) return { rows: deleted ? [] : [image] };
    if (sql.includes(' AS referenced')) return { rows: [{ referenced }] };
    if (sql.startsWith('INSERT INTO image_deletion_jobs')) { jobs.push({ id: values[0], filenames: JSON.parse(values[2]), completed_at: null }); return { rows: [] }; }
    if (sql.startsWith('DELETE FROM images')) { deleted = true; return { rows: [] }; }
    if (sql.includes('FROM image_deletion_jobs') && sql.includes('FOR UPDATE')) return { rows: jobs.filter(job => job.id === values[0] && !job.completed_at) };
    if (sql.includes('completed_at=clock_timestamp()')) { jobs.find(job => job.id === values[0]).completed_at = new Date(); return { rows: [] }; }
    return { rows: [] };
  } };
  const transaction = async action => {
    const snapshot = { jobs: jobs.length, deleted };
    try {
      const result = await action(db);
      if (rollback && deleted && !committed) throw new Error('rollback');
      committed = true;
      return result;
    } catch (error) { jobs.splice(snapshot.jobs); deleted = snapshot.deleted; throw error; }
  };
  const unlink = async target => {
    assert.ok(committed, 'files may only be removed after the metadata transaction commits');
    if (unlinkFailure) throw Object.assign(new Error('disk temporarily unavailable'), { code: 'EACCES' });
    return require('node:fs/promises').unlink(target);
  };
  return { directory, pool, transaction, unlink, jobs, calls, get deleted() { return deleted; }, destroy: () => rm(directory, { recursive: true, force: true }) };
}

test('unreferenced images queue durable jobs and unlink all variants only after commit', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure();
  try {
    const cleanup = createImageCleanup(env);
    const result = await cleanup.cleanupUnusedImages();
    assert.equal(result.queued, 1); assert.equal(result.completed, 1);
    assert.ok(env.deleted); assert.deepEqual(await readdir(env.directory), []);
    const owner = env.calls.findIndex(call => call.sql.includes('FOR NO KEY UPDATE'));
    const imageLock = env.calls.findIndex(call => call.sql.includes('FROM images') && call.sql.includes('FOR UPDATE'));
    const checked = env.calls.findIndex(call => call.sql.startsWith('UPDATE images SET last_cleanup_checked_at'));
    const refs = env.calls.findIndex(call => call.sql.includes(' AS referenced'));
    assert.ok(owner >= 0 && imageLock > owner && checked > imageLock && refs > checked);
    assert.equal(env.calls.filter(call => call.sql.includes(' AS referenced')).length, 1, 'all three filenames are checked in one reference query');
    assert.match(env.calls[0].sql, /24 hours/);
    assert.match(env.calls.find(call => call.sql.includes('FROM images') && call.sql.includes('FOR UPDATE')).sql, /24 hours/);
  } finally { await env.destroy(); }
});

test('reference recheck protects profile, listing, historical order and legacy delivery references', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure({ referenced: true });
  try {
    const result = await createImageCleanup(env).cleanupUnusedImages();
    assert.equal(result.protected, 1); assert.equal(result.queued, 0);
    assert.equal(env.deleted, false); assert.equal((await readdir(env.directory)).length, 3);
    const sql = env.calls.find(call => call.sql.includes(' AS referenced')).sql;
    assert.match(sql, /users/); assert.match(sql, /avatar/);
    assert.match(sql, /goods/); assert.match(sql, /images::text/);
    assert.match(sql, /orders/); assert.match(sql, /snapshot::text/);
    assert.match(sql, /delivery_evidence/); assert.match(sql, /row_to_json/);
  } finally { await env.destroy(); }
});

test('a metadata transaction rollback preserves all files and does not leave a deletion job', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure({ rollback: true });
  try {
    const result = await createImageCleanup(env).cleanupUnusedImages();
    assert.equal(result.stageFailed, 1); assert.equal(result.completed, 0);
    assert.equal(env.jobs.length, 0); assert.equal(env.deleted, false);
    assert.equal((await readdir(env.directory)).length, 3);
  } finally { await env.destroy(); }
});

test('filesystem failure preserves a pending durable job for retry', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure({ unlinkFailure: true });
  try {
    const result = await createImageCleanup(env).cleanupUnusedImages();
    assert.equal(result.queued, 1); assert.equal(result.retryPending, 1);
    assert.equal(env.jobs.length, 1); assert.equal(env.jobs[0].completed_at, null);
    assert.equal((await readdir(env.directory)).length, 3);
    const retry = createImageCleanup({ ...env, unlink: require('node:fs/promises').unlink });
    const second = await retry.retryImageDeletions();
    assert.equal(second.completed, 1); assert.deepEqual(await readdir(env.directory), []);
  } finally { await env.destroy(); }
});

test('malicious original metadata and malicious pending jobs cannot delete outside the image directory', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure();
  try {
    const badPool = { async query(sql) { return { rows: sql.includes('FROM images') ? [] : [{ id: 'bad' }] }; } };
    let unlinked = false;
    const cleanup = createImageCleanup({ ...env, pool: badPool, transaction: action => action({ async query(sql) { return { rows: sql.includes('FOR UPDATE') ? [{ id: 'bad', filenames: ['../outside.jpg'] }] : [] }; } }), unlink: async () => { unlinked = true; } });
    const result = await cleanup.retryImageDeletions();
    assert.equal(result.retryPending, 1); assert.equal(unlinked, false);
    await assert.rejects(cleanup.cleanupUnusedImages({ limit: 11 }), /1–10/);
  } finally { await env.destroy(); }
});

test('partial file deletion resumes safely when an earlier file is already absent', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure();
  try {
    let count = 0;
    const cleanup = createImageCleanup({ ...env, unlink: async target => {
      count++;
      if (count === 2) throw Object.assign(new Error('temporary file error'), { code: 'EACCES' });
      return env.unlink(target);
    } });
    const first = await cleanup.cleanupUnusedImages();
    assert.equal(first.retryPending, 1);
    assert.equal((await readdir(env.directory)).length, 2);
    const second = await cleanup.retryImageDeletions();
    assert.equal(second.completed, 1);
    assert.deepEqual(await readdir(env.directory), []);
  } finally { await env.destroy(); }
});

test('invalid original metadata fails before creating a job or deleting an image row', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure();
  try {
    let deleted = false, unlinked = false, inserted = false;
    const transaction = action => action({ async query(sql) {
      if (sql.includes('FROM images') && sql.includes('FOR UPDATE')) return { rows: [{ ...row(), filename: '../outside.jpg' }] };
      if (sql.startsWith('DELETE')) deleted = true;
      if (sql.startsWith('INSERT')) inserted = true;
      return { rows: [] };
    } });
    const result = await createImageCleanup({ ...env, transaction, unlink: async () => { unlinked = true; } }).cleanupUnusedImages();
    assert.equal(result.stageFailed, 1);
    assert.equal(deleted || unlinked || inserted, false);
    assert.equal((await readdir(env.directory)).length, 3);
  } finally { await env.destroy(); }
});

test('a reference committed before the owner lock recheck protects the image', async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const env = await infrastructure();
  try {
    let acquired = false, deleted = false;
    const transaction = action => action({ async query(sql) {
      if (sql.includes('FOR NO KEY UPDATE')) { acquired = true; return { rows: [{ id: 'owner' }] }; }
      if (sql.includes('FROM images') && sql.includes('FOR UPDATE')) return { rows: [row()] };
      if (sql.includes(' AS referenced')) { assert.ok(acquired); return { rows: [{ referenced: true }] }; }
      if (sql.startsWith('DELETE')) deleted = true;
      return { rows: [] };
    } });
    const result = await createImageCleanup({ ...env, transaction }).cleanupUnusedImages();
    assert.equal(result.protected, 1); assert.equal(result.queued, 0); assert.equal(deleted, false);
  } finally { await env.destroy(); }
});

for (const protectedKind of ['referenced', 'invalid']) test(`persistent cleanup checks rotate past ten ${protectedKind} oldest images to reach a later orphan`, async () => {
  const { createImageCleanup } = await import('../server/src/imageCleanup.js');
  const items = Array.from({ length: 11 }, (_, index) => ({
    id: `image-${index}`, user_id: 'owner', filename: protectedKind === 'invalid' && index < 10 ? `invalid-${index}.jpg` : `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}.jpg`,
    created: index, checked: null, referenced: index < 10,
  }));
  let clock = 0, orphanDeleted = false;
  const pool = { async query(sql, values) {
    const fair = sql.includes('last_cleanup_checked_at');
    const candidates = [...items].sort((a, b) => fair ? (a.checked ?? -1) - (b.checked ?? -1) || a.created - b.created : a.created - b.created);
    return { rows: candidates.slice(0, values[0]) };
  } };
  const transaction = async action => {
    let current;
    return action({ async query(sql, values) {
      if (sql.includes('FROM images') && sql.includes('FOR UPDATE')) { current = items.find(item => item.id === values[0]); return { rows: current ? [current] : [] }; }
      if (sql.startsWith('UPDATE images SET last_cleanup_checked_at')) { assert.ok(current); current.checked = ++clock; return { rows: [] }; }
      if (sql.includes(' AS referenced')) return { rows: [{ referenced: current.referenced }] };
      if (sql.startsWith('DELETE FROM images')) { orphanDeleted = current.id === 'image-10'; items.splice(items.indexOf(current), 1); }
      return { rows: [] };
    } });
  };
  const cleanup = createImageCleanup({ pool, transaction });
  const first = await cleanup.enqueueUnusedImages();
  assert.equal(protectedKind === 'referenced' ? first.protected : first.stageFailed, 10);
  const second = await cleanup.enqueueUnusedImages();
  assert.equal(second.queued, 1, 'a later orphan must not be starved by referenced oldest images');
  assert.equal(orphanDeleted, true);
  assert.equal(items.length, 10);
});
