import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, lstat, statfs, mkdir, open, rename, unlink, readFile } from 'node:fs/promises';
import {readResponseText,discardResponseBody} from './httpBody.js';

const run = promisify(execFile);
const backupRoot = '/var/backups/mini-market';
const timerNames = ['mini-market-orders.timer', 'mini-market-backup.timer', 'mini-market-maintenance.timer', 'mini-market-monitor.timer', 'mini-market-images.timer', 'mini-market-chat-retention.timer'];
const unavailable = () => ({ available: false });
async function probe(action, fallback = unavailable()) {
  try { return await action(); } catch { return fallback; }
}
export async function newestBackup(directory, suffix, now = new Date(), verifiedDirectory = null) {
  const entries = await readdir(directory, { withFileTypes: true });
  let latest;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
    if (verifiedDirectory) {
      const marker = path.join(verifiedDirectory, entry.name.slice(0, -suffix.length) + '.verified');
      try { if (!(await lstat(marker)).isFile()) continue; } catch { continue; }
    }
    const info = await lstat(path.join(directory, entry.name));
    if (!info.isFile() || info.size <= 0) continue;
    if (!latest || info.mtimeMs > latest.mtimeMs) latest = { filename: entry.name, bytes: String(info.size), mtimeMs: info.mtimeMs };
  }
  return latest ? { available: true, filename: latest.filename, bytes: latest.bytes, ageSeconds: Math.max(0, Math.floor((now.getTime() - latest.mtimeMs) / 1000)) } : { available: true, filename: null, ageSeconds: null };
}
function certificateFile() {
  try {
    const url = new URL(process.env.PUBLIC_BASE_URL);
    if (url.protocol !== 'https:' || !/^[a-zA-Z0-9.-]+$/.test(url.hostname)) return null;
    return `/etc/mini-market/tls/${url.hostname}/fullchain.pem`;
  } catch { return null; }
}
async function apiHealth() {
  const started = Date.now();
  const response = await fetch('http://127.0.0.1:3000/health', { signal: AbortSignal.timeout(5000) });
  if(!response.ok)await discardResponseBody(response);
  const result = response.ok ? JSON.parse(await readResponseText(response,16384)) : null;
  return { ok: response.ok && result?.ok === true, status: response.status, latencyMillis: Date.now() - started };
}
export async function memorySnapshot(read=()=>readFile('/proc/meminfo','utf8')) {
 try {
  const values=Object.fromEntries([...(await read()).matchAll(/^(MemTotal|MemFree|MemAvailable|Cached|SwapTotal|SwapFree):\s+(\d+) kB/gm)].map(m=>[m[1],Number(m[2])*1024]));
  if(!values.MemTotal || values.MemAvailable===undefined)throw Error('Unavailable Linux memory metrics');
  return {totalBytes:values.MemTotal,freeBytes:values.MemFree,availableBytes:values.MemAvailable,cachedBytes:values.Cached,swapTotalBytes:values.SwapTotal,swapUsedBytes:Math.max(0,(values.SwapTotal||0)-(values.SwapFree||0))};
 }catch{return {totalBytes:os.totalmem(),freeBytes:os.freemem(),availableBytes:null};}
}
export function createMonitor({ query, now = () => new Date(),
  accounting = null,
  memory = memorySnapshot, load = () => os.loadavg(),
  disk = () => statfs('/var/backups/mini-market', { bigint: true }),
  backup = newestBackup, health = apiHealth,
  command = (program, args) => run(program, args, { timeout: 8000, maxBuffer: 65536, env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }),
  certFile = certificateFile(),
} = {}) {
  return async function collect() {
    const checkedAt = now();
    const [database, diskStatus, databaseBackup, imageBackup, configBackup, api, certificate, timers, financial,maintenanceServices] = await Promise.all([
      probe(async () => {
        const storage=await query("SELECT clock_timestamp() database_time,pg_database_size(current_database())::text bytes,(SELECT coalesce(sum(n_live_tup),0)::text FROM pg_stat_user_tables) live_rows,(SELECT coalesce(sum(n_dead_tup),0)::text FROM pg_stat_user_tables) dead_rows");
        const tables = await query("SELECT to_regclass('public.order_job_failures') jobs,to_regclass('public.images') images");
        let jobs = { available: false };
        if (tables.rows[0]?.jobs) {
          const counts = await query("SELECT count(*)::text pending,count(*) FILTER(WHERE f.retry_at<=clock_timestamp())::text due FROM order_job_failures f JOIN orders o ON o.id=f.order_id WHERE o.status IN ('PENDING_PAYMENT','WAITING_DELIVERY','DELIVERED','DISPUTED','REFUNDING')");
          jobs = { available: true, pending: counts.rows[0].pending, due: counts.rows[0].due };
        }
        const images=tables.rows[0]?.images?await probe(async()=>{
          const r=await query(`SELECT
           (SELECT count(*)::text FROM (SELECT 1 FROM images WHERE created_at<=statement_timestamp()-interval '24 hours' AND (last_cleanup_checked_at IS NULL OR last_cleanup_checked_at<=statement_timestamp()-interval '24 hours') LIMIT 10001) q) cleanup_due,
           (SELECT count(*)::text FROM (SELECT 1 FROM images WHERE created_at<=statement_timestamp()-interval '48 hours' AND (last_cleanup_checked_at IS NULL OR last_cleanup_checked_at<=statement_timestamp()-interval '48 hours') LIMIT 10001) q) cleanup_overdue,
           (SELECT count(*)::text FROM (SELECT 1 FROM images WHERE list_filename IS NULL OR avatar_filename IS NULL LIMIT 10001) q) missing_variants,
           (SELECT count(*)::text FROM (SELECT 1 FROM image_deletion_jobs WHERE completed_at IS NULL LIMIT 10001) q) deletions_pending`);
          return {available:true,countCap:10001,...r.rows[0]};
        }):{available:false};
        return { ok: true, jobs,images,storage:storage.rows[0] };
      }, { ok: false, jobs: { available: false } }),
      probe(async () => { const info = await disk(); return { available: true, freeBytes: String(BigInt(info.bavail) * BigInt(info.bsize)),...(info.blocks!==undefined && info.bfree!==undefined?{totalBytes:String(BigInt(info.blocks)*BigInt(info.bsize)),usedBytes:String((BigInt(info.blocks)-BigInt(info.bfree))*BigInt(info.bsize))}:{}) }; }),
      probe(() => backup(`${backupRoot}/database`, '.dump', checkedAt, `${backupRoot}/sets`)),
      Promise.resolve({ enabled: false, required: false, reason: '图片备份按平台要求关闭' }),
      probe(() => backup(`${backupRoot}/config`, '.env', checkedAt, `${backupRoot}/sets`)),
      probe(health, { ok: false }),
      probe(async () => {
        if (!certFile) return unavailable();
        const result = await command('openssl', ['x509', '-enddate', '-noout', '-in', certFile]);
        const match = result.stdout.match(/^notAfter=(.+)$/m); const expiry = new Date(match?.[1]);
        if (!match || !Number.isFinite(expiry.getTime())) return unavailable();
        return { available: true, expiresAt: expiry.toISOString(), daysRemaining: Math.floor((expiry.getTime() - checkedAt.getTime()) / 86400000) };
      }),
      Promise.all(timerNames.map(name => probe(async () => {
        const result = await command('systemctl', ['show', name, '--no-pager', '--property=ActiveState', '--property=SubState', '--property=LastTriggerUSec', '--property=NextElapseUSecRealtime']);
        const values = Object.fromEntries(result.stdout.trim().split('\n').filter(line => /^(ActiveState|SubState|LastTriggerUSec|NextElapseUSecRealtime)=/.test(line)).map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
        return { name, available: true, ...values };
      }, { name, available: false }))),
      accounting ? probe(async()=>{const report=await accounting();return {available:!report.unavailable&&!report.stale&&!report.running,ok:report.ok,internalOk:report.internalOk,hasIssues:report.hasIssues,sourceReviewRequired:report.sourceReviewRequired,checkedAt:report.checkedAt,platform:report.platform,accountIssueCount:report.accountIssueCount,businessIssueCount:report.businessIssueCount};}) : Promise.resolve({available:false}),
      Promise.all([
        ['mini-market-chat-retention.service', 3 * 3600], ['mini-market-images.service', 3600], ['mini-market-maintenance.service', 36 * 3600],
      ].map(([name, maxAgeSeconds]) => probe(async () => {
        const result = await command('systemctl', ['show', name, '--property=Result', '--property=ExecMainExitTimestamp']);
        const values = Object.fromEntries(result.stdout.trim().split('\n').map(line => { const at=line.indexOf('='); return [line.slice(0,at),line.slice(at+1)]; }));
        const lastSuccess = Date.parse(values.ExecMainExitTimestamp);
        const stale = !Number.isFinite(lastSuccess) || lastSuccess > checkedAt.getTime() + 60000 || checkedAt.getTime() - lastSuccess > maxAgeSeconds * 1000;
        return { name, available: true, ok: values.Result === 'success' && !stale, stale, result: values.Result || 'unknown', lastRunAt: Number.isFinite(lastSuccess) ? new Date(lastSuccess).toISOString() : null };
      }, { name, available: false, ok: false }))),
    ]);
    const chatRetention = maintenanceServices[0];
    const warnings = [];
    if (!database.ok) warnings.push('database-unavailable');
    if(BigInt(database.storage?.bytes || '0')>1073741824n)warnings.push('database-growth-review');
    if(BigInt(database.storage?.dead_rows || '0')>10000n && BigInt(database.storage?.dead_rows || '0')>BigInt(database.storage?.live_rows || '0')/5n)warnings.push('database-vacuum-review');
    if (!api.ok) warnings.push('api-unavailable');
    if (!diskStatus.available || BigInt(diskStatus.freeBytes) < 5368709120n) warnings.push('disk-space');
    for (const [kind, item] of [['database', databaseBackup], ['config', configBackup]]) {
      if (item.available === false || item.ageSeconds === null || item.ageSeconds > 129600) warnings.push(`${kind}-backup-stale`);
    }
    if (!certificate.available || certificate.daysRemaining < 14) warnings.push('certificate-expiry');
    if (database.jobs.available && database.jobs.pending !== '0') warnings.push('order-job-retries');
    if(database.images?.available && database.images.cleanup_overdue!=='0')warnings.push('images-cleanup-backlog');
    if(database.images && !database.images.available && database.ok)warnings.push('images-inspection-unavailable');
    if (timers.some(timer => !timer.available || timer.ActiveState !== 'active')) warnings.push('timer-inactive');
    if(accounting){if(!financial.available)warnings.push('financial-check-incomplete');else if(financial.hasIssues||financial.internalOk===false)warnings.push('financial-integrity');else if(financial.sourceReviewRequired)warnings.push('financial-source-review');else if(!financial.ok)warnings.push('financial-integrity');}
    if(!chatRetention.available || !chatRetention.ok)warnings.push('chat-retention-failed');
    if(!maintenanceServices[1].ok)warnings.push('images-maintenance-failed');
    if(!maintenanceServices[2].ok)warnings.push('daily-maintenance-failed');
    const memoryStatus=await probe(memory,{availableBytes:null}),loads=load(),cpuCores=os.cpus().length;
    if(memoryStatus.availableBytes!==null && memoryStatus.availableBytes!==undefined && memoryStatus.availableBytes<memoryStatus.totalBytes*.1)warnings.push('memory-pressure');
    if(loads[1]>cpuCores*1.5)warnings.push('cpu-load-high');
    return { checkedAt: checkedAt.toISOString(), notificationsConfigured: false, warnings,
      database: { ok: database.ok,bytes:database.storage?.bytes,liveRowsEstimate:database.storage?.live_rows,deadRowsEstimate:database.storage?.dead_rows }, jobs: database.jobs, images:database.images,api, memory: memoryStatus, load: loads, cpuCores, disk: diskStatus,
      backups: { database: databaseBackup, images: imageBackup, config: configBackup }, certificate, timers,financial,chatRetention,maintenanceServices };
  };
}
export async function writeMonitorStatus(status, target = '/var/lib/mini-market/monitor/status.json') {
  await mkdir(path.dirname(target), { recursive: true, mode: 0o750 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o640);
    await handle.writeFile(`${JSON.stringify(status)}\n`);
    await handle.sync(); await handle.close(); handle = null;
    await rename(temporary, target);
  } finally { if (handle) await handle.close(); await unlink(temporary).catch(() => {}); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let pool;
  try {
    ({ pool } = await import('./db.js'));
    const {cachedIntegrityReport}=await import('./integrity.js');
    await writeMonitorStatus(await createMonitor({ query: (...args) => pool.query(...args),accounting:()=>cachedIntegrityReport() })());
  } catch { console.error('Monitor status collection failed'); process.exitCode = 1; }
  finally { if (pool) await pool.end(); }
}
