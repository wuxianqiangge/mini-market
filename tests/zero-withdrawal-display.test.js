const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('zero withdrawal limits read as unlimited and the real minimum remains one cent',()=>{
 const context={require:name=>name.endsWith('/homeSharing')?require('../utils/homeSharing'):name.includes('market')?{getWallet:()=>({spendablePoints:0,frozenPoints:0,withdrawablePoints:10,totalPoints:10}),getWithdrawalPolicy:()=>({minimum:0,maximum:0,dailyMaximum:0,dailyCount:0,feeBps:0})}:{formatPoints:n=>(n/100).toFixed(2)}};
 vm.createContext(context);vm.runInContext(fs.readFileSync('pages/points/index.js','utf8').split('Page(')[0],context);
 const v=context.walletView();assert.equal(v.minimumMinor,1);assert.equal(v.minimum,'0.01');assert.equal(v.feeBps,0);
 assert.match(v.withdrawalLimits,/单次金额不限/);assert.match(v.withdrawalLimits,/每日次数不限/);assert.match(v.withdrawalLimits,/每日金额不限/);
});

test('tiny withdrawals cannot submit a zero-net payout after rounding the fee',()=>{
 let page,notice='',modal=false;
 const market={getWallet:()=>({spendablePoints:0,frozenPoints:0,withdrawablePoints:10,totalPoints:10}),getWithdrawalPolicy:()=>({minimum:0,maximum:0,dailyMaximum:0,dailyCount:0,feeBps:5000})};
 const context={require:name=>name.endsWith('/homeSharing')?require('../utils/homeSharing'):name.includes('serverPage')?x=>x:name.includes('market')?market:require('../utils/points'),Page:p=>{page=p;},wx:{showToast:o=>{notice=o.title;},showModal:()=>{modal=true;}}};
 vm.createContext(context);vm.runInContext(fs.readFileSync('pages/points/index.js','utf8'),context);
 page.data.withdrawalAmount='0.01';page.submitWithdrawal();assert.match(notice,/到账须至少0.01元/);assert.equal(modal,false);
});
test('automatic channel rejects positive net below WeChat minimum before the confirmation modal',()=>{
 let page,notice='',modal=false;
 const market={getWallet:()=>({spendablePoints:0,frozenPoints:0,withdrawablePoints:100,totalPoints:100}),getWithdrawalPolicy:()=>({minimum:0,maximum:0,dailyMaximum:0,dailyCount:0,feeBps:1000})};
 const context={require:name=>name.endsWith('/homeSharing')?require('../utils/homeSharing'):name.includes('serverPage')?x=>x:name.includes('market')?market:require('../utils/points'),Page:p=>{page=p;},wx:{showToast:o=>{notice=o.title;},showModal:()=>{modal=true;}}};vm.createContext(context);vm.runInContext(fs.readFileSync('pages/points/index.js','utf8'),context);
 Object.assign(page.data,{withdrawalAmount:'0.10',payoutEnabled:true,payoutStatus:'TAKING_EFFECT'});page.submitWithdrawal();assert.match(notice,/0\.10/);assert.equal(modal,false);
});
