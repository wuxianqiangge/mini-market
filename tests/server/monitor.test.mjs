import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm, writeFile, utimes, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
let createMonitor, writeMonitorStatus, newestBackup;
try { ({ createMonitor, writeMonitorStatus, newestBackup } = await import('../../server/src/monitor.js')); } catch {}

test('Linux memory snapshot uses reclaimable available memory and separates swap and disk capacity',async()=>{
 const {memorySnapshot}=await import('../../server/src/monitor.js');
 const memory=await memorySnapshot(async()=> 'MemTotal: 4194304 kB\nMemFree: 100000 kB\nMemAvailable: 3145728 kB\nCached: 900000 kB\nSwapTotal: 1048576 kB\nSwapFree: 1000000 kB\n');
 assert.equal(memory.totalBytes,4*1024**3);assert.equal(memory.availableBytes,3*1024**3);assert.equal(memory.freeBytes,100000*1024);assert.equal(memory.swapUsedBytes,48576*1024);
 const m=createMonitor({query:async()=>({rows:[{jobs:null}]}),memory:async()=>memory,disk:async()=>({blocks:100n,bfree:30n,bavail:25n,bsize:1024n}),command:async()=>{throw Error('fixture');},backup:async()=>({available:false}),health:async()=>({ok:false})});
 const snapshot=await m();assert.equal(snapshot.memory.availableBytes,memory.availableBytes);assert.equal(snapshot.disk.totalBytes,'102400');assert.equal(snapshot.disk.usedBytes,'71680');assert.equal(snapshot.disk.freeBytes,'25600');assert.ok(snapshot.cpuCores>0);
});
function fixture(query) {
  return createMonitor({ query, now: () => new Date('2026-10-08T00:00:00Z'), memory: () => ({ totalBytes: 1000, freeBytes: 400 }), load: () => [0.1, 0.2, 0.3], disk: async () => ({ bavail: 20n, bsize: 1024n }), backup: async directory => ({ filename: directory.endsWith('database') ? 'latest.dump' : 'latest.tar.gz', ageSeconds: 7200, bytes: '100' }), health: async () => ({ ok: true }), command: async (program, args) => ({ stdout: args.some(arg => arg.endsWith('.service')) ? 'Result=success\nExecMainExitTimestamp=Thu 2026-10-08 00:00:00 UTC\n' : program === 'openssl' ? 'notAfter=Oct 20 00:00:00 2026 GMT\n' : 'ActiveState=active\nSubState=waiting\n' }), certFile: '/safe/fullchain.pem' });
}
test('image backlog is bounded and finished order failures are historical rather than active alerts',async()=>{
 const queries=[];const m=fixture(async sql=>{queries.push(sql);if(sql.includes('to_regclass'))return {rows:[{jobs:'order_job_failures',images:'images'}]};if(sql.includes('cleanup_due'))return {rows:[{cleanup_due:'10001',cleanup_overdue:'1',missing_variants:'0',deletions_pending:'0'}]};return {rows:[{pending:'0',due:'0'}]};});
 const s=await m();assert.equal(s.images.cleanup_due,'10001');assert.ok(s.warnings.includes('images-cleanup-backlog'));assert.equal(s.warnings.includes('order-job-retries'),false);
 assert.match(queries.find(q=>q.includes('FROM order_job_failures')),/JOIN orders/);assert.match(queries.find(q=>q.includes('cleanup_due')),/LIMIT 10001/);
});

test('active timers do not hide failed image or daily maintenance services', async () => {
  const monitor = createMonitor({ query: async () => ({ rows: [{ jobs: null }] }),
    command: async (program,args) => ({ stdout: args.some(arg => /(?:images|maintenance)\.service$/.test(arg)) ? 'Result=exit-code\nExecMainExitTimestamp=Thu 2026-10-08 00:00:00 UTC\n' : 'ActiveState=active\nResult=success\nExecMainExitTimestamp=Thu 2026-10-08 00:00:00 UTC\n' }),
    now: () => new Date('2026-10-08T00:05:00Z'), disk: async () => ({ bavail: 10n ** 10n, bsize: 1n }), backup: async () => ({ available: true, ageSeconds: 1 }), health: async () => ({ ok: true }) });
  const status = await monitor();
  assert.ok(status.warnings.includes('images-maintenance-failed'));
  assert.ok(status.warnings.includes('daily-maintenance-failed'));
});
test('monitor is read-only, skips optional missing job table, and emits no credentials', async () => {
  assert.ok(createMonitor, 'monitor implementation exists');
  const queries = [];
  const monitor = fixture(async sql => { queries.push(sql); return { rows: sql.includes('to_regclass') ? [{ jobs: null }] : [{ database_time: '2026-10-08T00:00:00Z' }] }; });
  const status = await monitor();
  assert.ok(queries.every(sql => /^SELECT/.test(sql))); assert.equal(queries.length, 2);
  assert.equal(status.database.ok, true); assert.equal(status.jobs.available, false); assert.equal(status.api.ok, true);
  assert.equal(status.chatRetention.ok, true); assert.ok(status.maintenanceServices.every(service => service.ok));
  assert.equal(status.disk.freeBytes, '20480'); assert.equal(status.certificate.daysRemaining, 12); assert.equal(status.notificationsConfigured, false);
  assert.equal(JSON.stringify(status).includes('DATABASE_URL'), false);
});
test('monitor exposes pending job count when its table exists and recovers each failing probe separately', async () => {
  assert.ok(createMonitor, 'monitor implementation exists');
  const monitor = fixture(async sql => {
    if (sql.includes('to_regclass')) return { rows: [{ jobs: 'order_job_failures' }] };
    if (sql.includes('order_job_failures')) return { rows: [{ pending: '4', due: '2' }] };
    return { rows: [{ database_time: '2026-10-08T00:00:00Z' }] };
  });
  const status = await monitor(); assert.deepEqual(status.jobs, { available: true, pending: '4', due: '2' });
  const failing = createMonitor({ query: async () => { throw new Error('postgresql://secret'); }, disk: async () => { throw new Error('private'); }, backup: async () => { throw new Error('private'); }, health: async () => { throw new Error('token'); }, command: async () => { throw new Error('secret'); }, certFile: '/safe/cert' });
  const failed = await failing(); assert.equal(failed.database.ok, false); assert.equal(failed.api.ok, false); assert.equal(failed.disk.available, false); assert.equal(JSON.stringify(failed).includes('secret'), false);
});
test('monitor status is replaced atomically as compact JSON without leftover temporary files', async () => {
  assert.ok(writeMonitorStatus, 'atomic monitor writer exists');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'market-monitor-'));
  try {
    const target = path.join(directory, 'status.json');
    await writeMonitorStatus({ checkedAt: 'first' }, target); await writeMonitorStatus({ checkedAt: 'second' }, target);
    assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { checkedAt: 'second' });
    assert.deepEqual(await readdir(directory), ['status.json']);
    if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o640);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('backup freshness ignores unfinished and empty files and reports newest completed archive', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'market-backup-probe-'));
  try {
    await writeFile(path.join(directory, 'older.dump'), 'older'); await writeFile(path.join(directory, 'newest.dump'), 'newest');
    await writeFile(path.join(directory, 'unfinished.dump.part'), 'part'); await writeFile(path.join(directory, 'empty.dump'), '');
    await utimes(path.join(directory, 'older.dump'), new Date('2026-10-06T00:00:00Z'), new Date('2026-10-06T00:00:00Z'));
    await utimes(path.join(directory, 'newest.dump'), new Date('2026-10-07T23:00:00Z'), new Date('2026-10-07T23:00:00Z'));
    assert.deepEqual(await newestBackup(directory, '.dump', new Date('2026-10-08T00:00:00Z')), { available: true, filename: 'newest.dump', bytes: '6', ageSeconds: 3600 });
    assert.deepEqual(await newestBackup(directory, '.tar.gz'), { available: true, filename: null, ageSeconds: null });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('backup monitoring ignores archives whose full set has no verified commit marker', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'market-verified-backup-'));
  try {
    await writeFile(path.join(directory, '20261008T000000Z.dump'), 'dump');
    const { mkdir } = await import('node:fs/promises');
    const sets = path.join(directory, 'sets'); await mkdir(sets);
    assert.equal((await newestBackup(directory, '.dump', new Date(), sets)).filename, null);
    await writeFile(path.join(sets, '20261008T000000Z.verified'), 'verified');
    assert.equal((await newestBackup(directory, '.dump', new Date(), sets)).filename, '20261008T000000Z.dump');
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('image backups disabled by policy neither probe image archives nor trigger stale warnings',async()=>{
 const probed=[];const monitor=createMonitor({query:async()=>({rows:[{jobs:null}]}),backup:async directory=>{probed.push(directory);return {available:true,ageSeconds:1};},health:async()=>({ok:true}),disk:async()=>({bavail:10n**10n,bsize:1n}),command:async()=>({stdout:'Result=success\nExecMainExitTimestamp=Thu 2026-10-08 00:00:00 UTC\nActiveState=active\n'}),now:()=>new Date('2026-10-08T00:00:00Z')});
 const result=await monitor();assert.equal(probed.some(p=>p.endsWith('/images')),false);assert.equal(result.backups.images.enabled,false);assert.equal(result.warnings.includes('images-backup-stale'),false);
});
