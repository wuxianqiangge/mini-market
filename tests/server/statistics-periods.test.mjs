import test from 'node:test';
import assert from 'node:assert/strict';
import {statisticsPeriods,validStatisticsDate} from '../../server/src/statisticsPeriods.js';
test('statistics periods use Beijing today and retain independent day, month and inclusive range',()=>{
 const v=statisticsPeriods(new URLSearchParams({day:'2026-10-20',month:'2024-02',from:'2026-09-30',to:'2026-10-22'}));
 assert.deepEqual(v.windows,[{key:'daily',start:'2026-10-20',end:'2026-10-20'},{key:'monthly',start:'2024-02-01',end:'2024-02-29'},{key:'range',start:'2026-09-30',end:'2026-10-22'}]);
 assert.equal(statisticsPeriods(new URLSearchParams(),Date.parse('2026-10-21T16:00:00Z')).day,'2026-10-22');
});
test('absent optional range preserves old API windows',()=>{
 assert.equal(statisticsPeriods(new URLSearchParams({day:'2026-10-22'})).windows.length,2);
 assert.equal(statisticsPeriods(new URLSearchParams({day:'2026-10-22',month:'2026-12'})).windows[1].end,'2026-12-31');
});
test('statistics periods reject partial, invalid and reversed intervals',()=>{
 for(const params of [{from:'2026-10-01'},{to:'2026-10-22'},{from:'2026-10-23',to:'2026-10-22'},{day:'2026-02-29'},{month:'2026-13'},{from:'1999-01-01',to:'2026-10-22'}])assert.throws(()=>statisticsPeriods(new URLSearchParams(params)));
 assert.equal(validStatisticsDate('2024-02-29'),true);assert.equal(validStatisticsDate('2026-02-30'),false);
});
