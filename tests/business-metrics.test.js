const test = require('node:test');
const assert = require('node:assert/strict');
test('business windows use Beijing calendar days, including exactly 29 preceding days', async () => {
  const { businessWindow } = await import('../server/src/businessMetrics.js');
  assert.deepEqual(businessWindow(new Date('2026-10-18T17:00:00Z')), { today: '2026-10-19', from: '2026-09-20' });
});
test('summary returns money as decimal strings, with explicit readiness and missing users', async () => {
  const { businessSummary } = await import('../server/src/businessMetrics.js');
  const db = { query: async () => ({ rows: [{ user_id: 'a', ready: false, sold_minor: '9007199254740993', sold30_minor: '10001' }] }) };
  const result = await businessSummary(db, ['a', 'b'], { asOf: new Date('2026-10-19T00:00:00Z') });
  assert.equal(result.get('a').soldMinor, '9007199254740993');
  assert.equal(result.get('a').sold30Minor, '10001');
  assert.equal(result.get('a').ready, false);
  assert.equal(result.get('b').soldMinor, '0');
});
