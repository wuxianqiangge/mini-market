const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePoints, formatPoints, calculateWithdrawalFee } = require('../utils/points');

test('parses point amounts into integer hundredths', () => {
  assert.equal(parsePoints('10'), 1000);
  assert.equal(parsePoints('10.25'), 1025);
  assert.equal(parsePoints('0.01'), 1);
});

test('rejects invalid or over-precision point amounts', () => {
  assert.equal(parsePoints('10.256'), null);
  assert.equal(parsePoints('0'), null);
  assert.equal(parsePoints('-1'), null);
  assert.equal(parsePoints('abc'), null);
});

test('formats integer hundredths without floating-point artifacts', () => {
  assert.equal(formatPoints(1005), '10.05');
  assert.equal(formatPoints(1000), '10');
  assert.equal(formatPoints(1), '0.01');
});

test('rounds the fifteen percent withdrawal fee half up to one hundredth', () => {
  assert.equal(calculateWithdrawalFee(1000), 150);
  assert.equal(calculateWithdrawalFee(1001), 150);
  assert.equal(calculateWithdrawalFee(1003), 150);
  assert.equal(calculateWithdrawalFee(1004), 151);
});

test('configurable fee uses integer rounding and supports free withdrawals',()=>{
 assert.equal(calculateWithdrawalFee(10000,500),500);
 assert.equal(calculateWithdrawalFee(1001,1234),124);
 assert.equal(calculateWithdrawalFee(10000,0),0);
 assert.throws(()=>calculateWithdrawalFee(10000,5001));
});
