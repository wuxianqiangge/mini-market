const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const entry = path.resolve(__dirname, '../scripts/test-project.cjs');
test('integration runner rejects production or malformed URLs without echoing credentials', () => {
  const sentinel=require('node:crypto').randomBytes(18).toString('hex');
  const sample=new URL('postgresql://localhost/mini_market');
  sample.username='test'; sample.password=sentinel;
  for (const url of [sample.href, 'not a valid URL '+sentinel]) {
    const child = spawnSync(process.execPath, [entry, 'integration'], { env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8' });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /Integration checks require the isolated/);
    assert.equal(child.stderr.includes(sentinel),false);
  }
});
test('unknown test mode fails instead of silently substituting unit checks', () => {
  const child = spawnSync(process.execPath, [entry, 'integraton'], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /Unknown test mode/);
});
