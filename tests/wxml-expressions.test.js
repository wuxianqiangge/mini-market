const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('project WXML expressions use raw operators rather than XML entities', () => {
  const failures = [];
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'vendor') continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (file.endsWith('.wxml')) {
        for (const match of fs.readFileSync(file, 'utf8').matchAll(/\{\{[\s\S]*?\}\}/g)) {
          if (/&(?:amp|lt|gt);/.test(match[0])) failures.push(file + ': ' + match[0]);
        }
      }
    }
  }
  for (const directory of ['pages', 'components', 'custom-tab-bar', 'utils']) scan(directory);
  assert.deepEqual(failures, []);
});

test('package guard rejects escaped operators with a source location', () => {
  const { validateWxmlExpressions } = require('../scripts/wxml-expressions.cjs');
  assert.throws(() => validateWxmlExpressions('<view>\n{{ready &amp;&amp; visible}}</view>', 'page.wxml'), /page\.wxml:2/);
  assert.throws(() => validateWxmlExpressions('{{count &lt; 5}}', 'page.wxml'), /escaped operator/);
  assert.doesNotThrow(() => validateWxmlExpressions('<view>{{ready && count < 5}}</view> &amp;', 'page.wxml'));
  assert.doesNotThrow(() => validateWxmlExpressions('{{ready ? "&amp;" : ""}}', 'page.wxml'));
  assert.doesNotThrow(() => validateWxmlExpressions("{{ready ? 'it\\'s &amp;' : ''}}", 'page.wxml'));
  const prepare = fs.readFileSync('scripts/prepare-wechat-package.cjs', 'utf8');
  assert.match(prepare, /validateWxmlExpressions\(text,\s*file\)/);
});
