const mockIdentity = require('./offline-identity.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const python = process.env.TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
let source = '';
try { source = fs.readFileSync(path.join(__dirname, '../deploy/restore-drill-native.sh'), 'utf8'); } catch {}
function archiveTest(entries, callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'market-restore-'));
  try {
    const archive = path.join(directory, 'images.tar.gz'); const output = path.join(directory, 'restore'); fs.mkdirSync(output);
    const fixture = spawnSync(python, ['-c', 'import tarfile,io,json,sys\nwith tarfile.open(sys.argv[1],"w:gz") as archive:\n for entry in json.loads(sys.argv[2]):\n  item=tarfile.TarInfo(entry["name"]);item.type={"file":tarfile.REGTYPE,"dir":tarfile.DIRTYPE,"link":tarfile.SYMTYPE,"hardlink":tarfile.LNKTYPE}[entry["type"]];item.linkname=entry.get("link","");data=entry.get("data","").encode();item.size=len(data) if item.isreg() else 0;archive.addfile(item,io.BytesIO(data) if item.isreg() else None)', archive, JSON.stringify(entries)], { encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const match = source.match(/<<'PY_IMAGES'\r?\n([\s\S]+?)\r?\nPY_IMAGES/);
    assert.ok(match, 'restore archive implementation exists');
    const execute = mode => spawnSync(python, ['-c', match[1], archive, output, mode], { encoding: 'utf8' });
    callback({ execute, output, directory });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
const id = mockIdentity.sampleId(3);
test('restore archive extracts original and variants without overwriting existing targets', () => {
  archiveTest([{ name: 'images', type: 'dir' }, { name: `images/${id}.jpg`, type: 'file', data: 'original' }, { name: `images/${id}-avatar.jpg`, type: 'file', data: 'avatar' }], ({ execute, output }) => {
    assert.equal(execute('validate').status, 0); assert.deepEqual(fs.readdirSync(output), []);
    const restored = execute('extract'); assert.equal(restored.status, 0, restored.stderr); assert.equal(fs.readFileSync(path.join(output, 'images', `${id}.jpg`), 'utf8'), 'original');
    assert.notEqual(execute('extract').status, 0); assert.equal(fs.readFileSync(path.join(output, 'images', `${id}.jpg`), 'utf8'), 'original');
  });
});
test('restore rejects traversal, absolute paths, symlinks, hardlinks and duplicate members before extraction', () => {
  for (const entries of [
    [{ name: '../outside.jpg', type: 'file' }], [{ name: `/images/${id}.jpg`, type: 'file' }],
    [{ name: `images/${id}.jpg`, type: 'link', link: '/outside' }], [{ name: `images/${id}.jpg`, type: 'hardlink', link: '/outside' }],
    [{ name: `images/${id}.jpg`, type: 'file' }, { name: `images/${id}.jpg`, type: 'file' }],
  ]) archiveTest(entries, ({ execute, output }) => { assert.notEqual(execute('extract').status, 0); assert.deepEqual(fs.readdirSync(output), []); });
});
test('restore supports backups with an empty image directory or no image members', () => {
  for (const entries of [[], [{ name: 'images/', type: 'dir' }]]) archiveTest(entries, ({ execute, output }) => {
    const restored = execute('extract'); assert.equal(restored.status, 0, restored.stderr); assert.deepEqual(fs.readdirSync(path.join(output, 'images')), []);
  });
});
