const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const mode = process.argv[2] || 'unit';
if (!['unit', 'integration', 'transport'].includes(mode)) throw new Error('Unknown test mode');
const integration = mode === 'integration';
const transport = mode === 'transport';
const serverTests = path.join(root, 'tests/server');
const tmp = integration || transport ? require('node:os').tmpdir() : path.join(root, 'deploy/artifacts/test-tmp');
fs.mkdirSync(tmp, { recursive: true });
const env = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
function run(args) {
  const child = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status || 1);
}
if (transport) {
  run(['--test', path.join(serverTests, 'realtime.test.mjs')]);
} else if (integration) {
  // Explicitly refuse production before importing any database-backed module.
  let isolated = false;
  try { isolated = new URL(env.DATABASE_URL || 'postgresql:///missing').pathname === '/mini_market_integration_test'; } catch {}
  if (!isolated) {
    throw new Error('Integration checks require the isolated mini_market_integration_test database');
  }
  const files = fs.readdirSync(serverTests).filter(name => /\.integration(?:\.test)?\.mjs$/.test(name) || name === 'realtime.test.mjs').sort();
  // Independent processes prevent one suite closing a pool another suite uses.
  for (const name of files) run([...(name==='payouts.integration.test.mjs'?['--experimental-test-module-mocks']:[]),path.join(serverTests, name)]);
  run([path.join(root, 'tests/image-encoding.integration.mjs')]);
} else {
  const files = fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.js')).sort().map(name => path.join(root, 'tests', name));
  files.push(...fs.readdirSync(serverTests).filter(name => name.endsWith('.test.mjs') && !name.includes('.integration.') && name !== 'realtime.test.mjs').sort().map(name => path.join(serverTests, name)));
  run(['--require', path.join(root, 'tests/demo-mode.cjs'), '--test', ...files]);
}
