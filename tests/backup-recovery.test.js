const mockIdentity = require('./offline-identity.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createCipheriv, randomBytes } = require('node:crypto');
const python = process.env.TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const backup = fs.readFileSync(path.join(__dirname, '../deploy/backup-db-native.sh'), 'utf8');
const restore = fs.readFileSync(path.join(__dirname, '../deploy/restore-drill-native.sh'), 'utf8');
const embedded = (source, marker) => {
  const match = source.match(new RegExp("<<'" + marker + "'\\r?\\n([\\s\\S]+?)\\r?\\n" + marker));
  assert.ok(match, `${marker} implementation exists`); return match[1];
};
function temporary(action) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'market-recovery-'));
  try { action(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
function addSet(root, stamp, verified = true) {
  for (const [dir, suffix] of [['database', '.dump'], ['config', '.env']]) fs.writeFileSync(path.join(root, dir, stamp + suffix), 'fixture');
  if (verified) {
    const marker = path.join(root, 'sets', stamp + '.verified'); fs.writeFileSync(marker, 'database config verified');
    fs.utimesSync(marker, new Date('2020-01-01'), new Date('2020-01-01'));
  }
}
test('even fresh backup bursts retain at most fourteen complete sets',()=>temporary(root=>{
 for(const dir of ['database','config','sets'])fs.mkdirSync(path.join(root,dir));
 for(let n=1;n<=20;n++){const stamp='20261018T'+String(n).padStart(6,'0')+'Z';addSet(root,stamp);fs.utimesSync(path.join(root,'sets',stamp+'.verified'),new Date(),new Date());}
 const r=spawnSync(python,['-c',embedded(backup,'PY_RETENTION'),root],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.equal(fs.readdirSync(path.join(root,'sets')).length,14);
}));
test('project artifact pruning keeps newest copies, recent directories and files outside its root',()=>temporary(root=>{
 const program=path.resolve('deploy/prune-project-artifacts.py');
 const script="import runpy,pathlib,os,sys,time\nm=runpy.run_path(sys.argv[1]);r=pathlib.Path(sys.argv[2]);now=time.time()\nfor n in range(6):\n p=r/('copy-'+str(n));p.mkdir();(p/'code').write_text('source');os.utime(p,(now-900000+n,now-900000+n))\nassert m['prune'](r,3,r'copy-[0-9]+',now=now)==3\nassert sorted(p.name for p in r.iterdir())==['copy-3','copy-4','copy-5']\nrecent=r/'copy-0';recent.mkdir();assert m['prune'](r,3,r'copy-[0-9]+',now=now)==1\nassert recent.exists()\n";
 const r=spawnSync(python,['-c',script,program,root],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
}));
test('retention prunes expired complete sets while preserving the last verified set and all legacy files', () => temporary(root => {
  for (const dir of ['database', 'images', 'config', 'sets']) fs.mkdirSync(path.join(root, dir));
  addSet(root, '20200101T000000Z'); addSet(root, '20200102T000000Z'); addSet(root, '20200103T000000Z', false);
  fs.writeFileSync(path.join(root, 'database', 'legacy.dump'), 'legacy');
  const run = () => spawnSync(python, ['-c', embedded(backup, 'PY_RETENTION'), root], { encoding: 'utf8' });
  let result = run(); assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(root, 'database', '20200101T000000Z.dump')), false);
  assert.equal(fs.existsSync(path.join(root, 'database', '20200102T000000Z.dump')), true);
  assert.equal(fs.existsSync(path.join(root, 'database', '20200103T000000Z.dump')), true);
  assert.equal(fs.existsSync(path.join(root, 'database', 'legacy.dump')), true);
  result = run(); assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(root, 'sets', '20200102T000000Z.verified')), true);
}));

test('restore rejects missing variants, mismatched bytes and missing historical reference images', () => temporary(root => {
  const id = mockIdentity.sampleId(3);
  const original = `${id}.jpg`, variant = `${id}-list.jpg`;
  const input = path.join(root, 'references.ndjson'); const directory = path.join(root, 'images'); fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, original), 'image');
  const run = rows => {
    fs.writeFileSync(input, rows.map(row => JSON.stringify(row)).join('\n'));
    return spawnSync(python, ['-c', embedded(restore, 'PY_REFERENCES'), input, directory], { encoding: 'utf8' });
  };
  assert.equal(run([{ files: [[original, 5]] }, { reference: { snapshot: { image: `https://example.test/images/${original}` } } }]).status, 0);
  assert.notEqual(run([{ files: [[original, 9]] }]).status, 0);
  assert.notEqual(run([{ files: [[original, 5], [variant, 1]] }]).status, 0);
  assert.notEqual(run([{ reference: { images: [`https://example.test/images/${variant}`] } }]).status, 0);
  fs.writeFileSync(path.join(directory, variant), 'variant');
  assert.equal(run([{ reference: { images: [`https://example.test/images/${variant}`] } }]).status, 0);
}));

test('offline restore phone validation accepts the matching key and rejects missing or wrong keys without printing plaintext', () => temporary(root => {
  const key = randomBytes(32), id = 'fixture-user', phone = mockIdentity.fullPhone, iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(Buffer.from(`user-phone:v1:${id}`));
  const ciphertext = Buffer.concat([cipher.update(phone), cipher.final()]);
  const row = { id, ciphertext: ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.') };
  const config = path.join(root, 'private.env'), records = path.join(root, 'phones.ndjson'); fs.writeFileSync(records, JSON.stringify(row));
  const run = value => { fs.writeFileSync(config, value); return spawnSync(process.execPath, ['--input-type=module', '-', config, records], { input: embedded(restore, 'JS_PHONE_KEY'), encoding: 'utf8' }); };
  for (const [value, expected] of [[`PHONE_ENCRYPTION_KEY=${key.toString('hex')}\n`, 0], [`PHONE_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}\n`, 1], ['', 1]]) {
    const result = run(value); assert.equal(result.status, expected, result.stderr); assert.equal((result.stdout + result.stderr).includes(phone), false);
  }
}));

test('new automatic and manual backups deliberately omit image archives',()=>{
 const manual=fs.readFileSync(path.join(__dirname,'../deploy/backup-native.sh'),'utf8');
 assert.doesNotMatch(backup,/tar -czf|task_image_bytes|exec 8<>/);
 assert.match(backup,/database config verified/);
 assert.doesNotMatch(manual,/tar -czf/);
 assert.match(restore,/--without-images/);
 assert.match(restore,/Image restoration deliberately skipped/);
});


test('database-only rotation preserves prior image-bearing verified sets',()=>temporary(root=>{
 for(const dir of ['database','images','config','sets'])fs.mkdirSync(path.join(root,dir));
 const stamp='20190101T000000Z';for(const [dir,suffix]of [['database','.dump'],['images','.tar.gz'],['config','.env']])fs.writeFileSync(path.join(root,dir,stamp+suffix),'old');
 const marker=path.join(root,'sets',stamp+'.verified');fs.writeFileSync(marker,'database images config verified');fs.utimesSync(marker,new Date('2020-01-01'),new Date('2020-01-01'));
 addSet(root,'20200101T000000Z');addSet(root,'20200102T000000Z');const r=spawnSync(python,['-c',embedded(backup,'PY_RETENTION'),root],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 for(const [dir,suffix]of [['database','.dump'],['images','.tar.gz'],['config','.env']])assert.equal(fs.existsSync(path.join(root,dir,stamp+suffix)),true);
}));
