import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, tradeLimit, withdrawalLimit, evaluateSignals, parseDelivery } from '../../server/src/riskPolicy.js';
test('new/normal account trade limits use integer minor units',()=>{
  assert.equal(tradeLimit({ageDays:1,amountMinor:10000,dailyMinor:20000},defaults),null);
  assert.match(tradeLimit({ageDays:1,amountMinor:10001,dailyMinor:0},defaults),/单笔/);
  assert.match(tradeLimit({ageDays:1,amountMinor:10000,dailyMinor:20001},defaults),/每日/);
  assert.equal(tradeLimit({ageDays:8,amountMinor:30000,dailyMinor:0},defaults),null);
  assert.match(tradeLimit({ageDays:8,amountMinor:30001,dailyMinor:0},defaults),/单笔/);
});
test('withdrawal limits reject over-limit amount, daily total, count and invalid money',()=>{
  assert.equal(withdrawalLimit({amountMinor:1000,dailyMinor:0,dailyCount:0},defaults),null);
  for(const input of [{amountMinor:999},{amountMinor:20001},{amountMinor:1000,dailyMinor:30000},{amountMinor:1000,dailyCount:2},{amountMinor:1.5}]) assert.ok(withdrawalLimit({dailyMinor:0,dailyCount:0,...input},defaults));
});
test('same IP alone is informational; reciprocal and frequent pairs pause settlement',()=>{
  assert.equal(evaluateSignals({sameIp:true},defaults).hold,false);
  assert.equal(evaluateSignals({sameIp:true},defaults).reasons[0].code,'SHARED_NETWORK');
  assert.equal(evaluateSignals({reciprocalCount:2},defaults).hold,true);
  assert.equal(evaluateSignals({pairCount:5},defaults).hold,true);
});
test('text-only delivery ignores screenshots and requires all textual fields',()=>{
  const proof=parseDelivery({game:' 游戏 ',gameServer:'一服',recipient:'买家',description:'已交付',images:['private.jpg']});
  assert.deepEqual(proof,{game:'游戏',gameServer:'一服',recipient:'买家',description:'已交付'});
  assert.throws(()=>parseDelivery({description:'已交付'}));
});
