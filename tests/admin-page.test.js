const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function setup(){
 const nodes=new Map();const el=id=>{if(!nodes.has(id)){const classes=new Set();nodes.set(id,{value:'',textContent:'',disabled:false,children:[],classList:{add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)},replaceChildren(...items){this.children=items;},append(...items){this.children.push(...items);},close(){this.open=false;},showModal(){this.open=true;},listeners:{},addEventListener(type,handler){this.listeners[type]=handler;}});}return nodes.get(id);};
 const resolvers=[];const timers=new Map();let timerId=0,requests=0;let resolveRequest;const context=vm.createContext({document:{getElementById:el,createTextNode:value=>value,querySelector:selector=>el(selector),querySelectorAll:()=>[],addEventListener(){},createElement:()=>({append(){},replaceChildren(){},click(){},style:{},dataset:{}})},fetch:(_url,options)=>new Promise((resolve,reject)=>{requests++;resolveRequest=resolve;resolvers.push(resolve);options?.signal?.addEventListener('abort',()=>reject(new Error('aborted')));}),setTimeout(fn,ms){const id=++timerId;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},setInterval(){return 1;},AbortController,MutationObserver:class{observe(){}},console});
 vm.runInContext(fs.readFileSync('server/admin.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1],context);
 return {context,el,timers,respondAt:(index,data)=>resolvers[index]({ok:true,status:200,json:async()=>data}),requests:()=>requests,respond:(data={items:[]})=>resolveRequest({ok:true,status:200,json:async()=>data})};
}

test('fund editor makes increase and deduction explicit with a live before/after preview',()=>{
 const f=setup();f.context.snapshot={incomeMinor:'1000',freeMinor:'300'};vm.runInContext('fundsSnapshot=snapshot',f.context);
 f.el('fundsDirection').value='credit';f.el('fundsAmount').value='1.50';f.context.updateFundsPreview();
 assert.match(f.el('fundsPreview').textContent,/增加.*\+1.50/);assert.match(f.el('fundsPreview').textContent,/11.50/);
 f.el('fundsDirection').value='debit';f.context.updateFundsPreview();assert.match(f.el('fundsPreview').textContent,/扣减.*-1.50/);assert.match(f.el('fundsPreview').textContent,/8.50/);
 f.el('fundsAmount').value='4';f.context.updateFundsPreview();assert.match(f.el('fundsPreview').textContent,/可扣减.*不足/);
});

test('closed and cancel-restricted users have distinct labelled status components',()=>{
 const f=setup(),nodes=[];f.context.appendUserStatus({append:n=>nodes.push(n)},{closed:true,closedAtText:'2026-10-19 10:00',cancelGuard:{enabled:true,blocked:true,recentCount:3,limit:3,windowMinutes:30,blockedUntilText:'2026-10-19 13:00'}});
 assert.ok(nodes.some(n=>/已注销/.test(n.textContent)&&n.className.includes('danger')));
 assert.ok(nodes.some(n=>/13:00/.test(n.textContent)&&n.className.includes('warn')));
 assert.ok(nodes.some(n=>/10:00/.test(n.textContent)));
});

test('hidden empty notices cannot be made visible by callout or notice display styles',()=>{
 const html=fs.readFileSync('server/admin.html','utf8');assert.match(html,/\[hidden\]\{display:none!important\}/);
 assert.match(html,/＋ 增加余额（给用户加）/);assert.match(html,/− 扣减余额（从用户扣）/);
});

test('releasing cancellation guard sends reviewed version and reason without clearing other restrictions',async()=>{
 const f=setup();let sent;f.context.reasonDialog=async()=> '核实买家误操作后解除';f.context.confirm=()=>true;f.context.api=async(path,body)=>{sent={path,body};return {};};f.context.loadOperations=async()=>{};
 await f.context.releaseUserCancelGuard({userId:'buyer',userCode:'U000001',cancelGuard:{stateVersion:'version'}});
 assert.equal(sent.path,'/users/buyer/cancel-guard/release');assert.equal(sent.body.expectedStateVersion,'version');assert.match(sent.body.reason,/核实/);
});

test('single-user review browsing resets pagination and preserves received/written scope',async()=>{
 const f=setup();let path;f.context.URLSearchParams=URLSearchParams;f.context.api=async p=>{path=p;return {items:[],hasMore:false};};
 vm.runInContext("selectedSection='reviews';reviewsPage=4",f.context);f.el('reviewUserSearch').value='U000105';f.el('reviewDirection').value='written';
 await f.el('applyReviewFilter').onclick();assert.match(path,/userId=U000105/);assert.match(path,/direction=written/);assert.match(path,/page=0/);
 await f.el('clearReviewFilter').onclick();assert.doesNotMatch(path,/userId=/);assert.equal(f.el('reviewUserSearch').value,'');
});

test('current restrictions show a labelled reason and never claim unrestricted when auto-blocked',()=>{
 const f=setup(),nodes=[];f.context.renderUserRestrictions({append:n=>nodes.push(n)},{restrictions:[{scope:'trading',reason:'核实异常交易',updatedAtText:'2026-10-19T00:00:00Z'}],cancelGuard:{enabled:true,blocked:true,recentCount:3,limit:3,windowMinutes:30,blockedUntilText:'2026-10-19 13:00'}});
 assert.ok(nodes.some(n=>/交易已限制/.test(n.textContent)&&/核实异常交易/.test(n.textContent)&&n.className.includes('danger')));
 assert.ok(nodes.some(n=>/连续取消/.test(n.textContent)));
});

test('unrestricted users show only 无 even with earlier cancellation counters',()=>{
 const f=setup(),nodes=[];f.context.renderUserRestrictions({append:n=>nodes.push(n)},{restrictions:[],cancelGuard:{enabled:true,blocked:false,recentCount:2,limit:3}});
 assert.deepEqual(nodes.map(n=>n.textContent),['无']);
});

test('cancel purchase release is placed directly under a red restriction status',()=>{
 const f=setup(),nodes=[];f.context.renderUserRestrictions({append:n=>nodes.push(n)},{userId:'buyer',userCode:'U000001',restrictions:[],cancelGuard:{blocked:true,canReset:true,stateVersion:'version',blockedUntilText:'明天'}});
 assert.ok(nodes.some(n=>n.className.includes('danger')&&/暂停购买/.test(n.textContent)));
 assert.ok(nodes.some(n=>n.textContent==='解除购买限制'&&typeof n.onclick==='function'));
});

test('manual trading block has its own clear purchase/trading release button',()=>{
 const f=setup(),nodes=[];f.context.renderUserRestrictions({append:n=>nodes.push(n)},{restrictions:[{scope:'trading',reason:'已核实交易风险'}]});
 assert.ok(nodes.some(n=>n.textContent==='解除购买/交易限制'));
});

test('user page uses five compact columns and collapses infrequent account actions',()=>{
 const html=fs.readFileSync('server/admin.html','utf8');assert.match(html,/<th>交易与评分<\/th>/);assert.match(html,/user-more/);assert.match(html,/账户管理/);assert.match(html,/compactFundsText\(item\)/);
});

test('user row renders five cells with three quick actions and the release under current restrictions',async()=>{
 const f=setup();f.context.URLSearchParams=URLSearchParams;f.context.document.createElement=tag=>({tag,children:[],style:{},append(...n){this.children.push(...n);},prepend(...n){this.children.unshift(...n);}});
 f.context.api=async()=>({hasMore:false,items:[{userId:'buyer',userCode:'U000001',nickname:'买家',createdAtText:'2026-10-19',renameCount:0,restrictions:[],walletMinor:{withdrawable:'0'},incomeMinor:{eligible:'0',cooling:'0',held:'0'},orderSummary:{},merchant:{averageScore:null,reviewCount:'0',statsReady:true,shipping30Count:'0',averageShipMs:null},cancelGuard:{blocked:true,canReset:true,stateVersion:'version',blockedUntilText:'明天'}}]});
 await f.context.loadOperations('users');assert.equal(f.el('error').textContent,'');const row=f.el('usersRows').children[0];assert.equal(row.children.length,5);assert.ok(row.children[3].children.some(n=>n.textContent==='解除购买限制'));
 const actions=row.children[4];assert.equal(actions.children[0].children.length,3);assert.equal(actions.children[1].tag,'details');
});

test('user performance shows zero ratings, shipping samples and missing statistics honestly',()=>{
 const f=setup();const zero=f.context.userPerformanceText({merchant:{averageScore:'0.0',reviewCount:'1',statsReady:true,shipping30Count:'2',averageShipMs:'7200000'}});
 assert.match(zero,/0.0 \/ 5/);assert.match(zero,/2小时/);assert.match(zero,/2笔/);
 assert.match(f.context.userPerformanceText({merchant:{averageScore:null,reviewCount:'0',statsReady:false}}),/统计中/);
 assert.match(f.context.userPerformanceText({merchant:{averageScore:null,reviewCount:'0',statsReady:true,shipping30Count:'0',averageShipMs:null}}),/暂无.*样本/);
});

test('server status presentation distinguishes memory from disk and stale from healthy',()=>{
 const f=setup(),status={checkedAt:'2026-10-19T00:00:00Z',warnings:[],memory:{totalBytes:4*1024**3,availableBytes:3*1024**3},disk:{available:true,totalBytes:String(70*1024**3),usedBytes:String(6*1024**3),freeBytes:String(64*1024**3)},cpuCores:4,load:[.2,.1,.1],database:{ok:true,bytes:'4096'},api:{ok:true,latencyMillis:10},backups:{},timers:[]};
 const normal=f.context.monitorPresentation(status);assert.equal(normal.tone,'success');
 assert.ok(normal.metrics.some(m=>m.label==='可用内存'&&/3.00 GiB/.test(m.value)));
 assert.ok(normal.metrics.some(m=>m.label==='硬盘已用'&&/6.00 GiB/.test(m.value)));
 assert.equal(f.context.monitorPresentation({...status,stale:true}).tone,'warn');
 assert.equal(f.context.monitorPresentation({available:false}).tone,'danger');
 assert.match(f.context.monitorPresentation({...status,memory:{totalBytes:4*1024**3,freeBytes:123}}).metrics.find(m=>m.label==='可用内存').value,/未提供/);
});

test('late server status responses cannot repopulate private data after logout',async()=>{
 const f=setup();let resolve;f.context.api=()=>new Promise(r=>resolve=r);const pending=f.el('loadMonitor').onclick();f.el('logout').onclick();resolve({checkedAt:'2026-10-19T00:00:00Z',warnings:[]});await pending;
 assert.equal(f.el('monitorMetrics').children.length,0);assert.match(f.el('monitorSummary').textContent,/登录|退出/);
});

test('accounting renders grouped summaries inline and opens details only on request',()=>{
 const f=setup(),platform=Object.fromEntries(['issued','admin_adjustments','wechat_paid','wechat_refunded','payment_held','circulating','withdrawn','net_paid','fees','difference','eligible','cooling','risk_held'].map(k=>[k,'0']));
 f.context.renderAccounting({ok:true,platform,checkedAt:'2026-10-19T00:00:00Z',accountIssueCount:0,businessIssueCount:0,withdrawalIssueCount:0,orderIssueCount:0});
 assert.equal(f.el('platformTotals').children.length,3);assert.equal(f.el('accountingIssues').children.length,4);assert.equal(f.el('report').textContent,'');assert.equal(f.el('showAccountingDetails').disabled,false);
 f.el('showAccountingDetails').onclick();assert.match(f.el('report').textContent,/核对一致/);f.el('logout').onclick();assert.equal(f.el('accountingIssues').children.length,0);assert.equal(f.el('showAccountingDetails').disabled,true);
});

test('settings provide navigation, isolate emergency actions and keep integration checks on demand',()=>{
 const html=fs.readFileSync('server/admin.html','utf8');for(const target of ['settingsOrders','settingsControls','merchantRulesCard','settingsNotices','settingsPayment'])assert.ok(html.includes('href="#'+target+'"'));
 assert.match(html,/class="emergency-tools"/);assert.doesNotMatch(html,/return Promise\.all\(\[el\('loadRules'\)\.onclick\(\),el\('loadControls'\)\.onclick\(\),el\('loadPaymentConfig'\)/);
});

test('starting a new accounting check invalidates old details and summaries',async()=>{
 const f=setup();f.el('token').value='test-token';f.el('platformTotals').children=['old'];f.el('accountingIssues').children=['old'];f.el('showAccountingDetails').disabled=false;
 const request=f.el('integrity').onclick();assert.equal(f.el('platformTotals').children.length,0);assert.equal(f.el('accountingIssues').children.length,0);assert.equal(f.el('showAccountingDetails').disabled,true);
 [...f.timers.values()].find(t=>t.ms===30000).fn();await request;
});
test('logout prevents an earlier administrator request from restoring verified state',async()=>{
 const {context,el,respond}=setup();el('token').value='test-administrator-token';const pending=context.api('/orders?status=all');el('logout').onclick();respond();await assert.rejects(pending);assert.equal(el('token').value,'');assert.equal(el('connection').classList.contains('connected'),false);assert.equal(el('connection').textContent,'已退出');
});
test('administration amount display preserves integers beyond JavaScript Number precision',()=>{
 const {context}=setup();
 assert.equal(context.preciseAmount('9007199254740993'),'90071992547409.93');
 assert.equal(context.preciseAmount('-1'),'-0.01');
 assert.equal(context.preciseAmount('0'),'0.00');
});
test('administrator API preserves an explicit rejection status',async()=>{
 const f=setup();f.el('token').value='test-token';f.context.fetch=async()=>({ok:false,status:409,json:async()=>({error:'余额已变化'})});
 await assert.rejects(f.context.api('/users/test/funds/correct',{}),e=>e.status===409);
});
for(const status of [409,undefined])test('fund correction '+(status?'explicit rejection unlocks editing':'uncertain outcome retains the same request'),async()=>{
 const f=setup(),snapshot={userCode:'U000001',incomeMinor:'0',freeMinor:'0',lots:[],corrections:[]};
 f.context.api=async(path,body)=>{if(body)throw Object.assign(Error('test error'),{status});return snapshot;};
 f.context.snapshot=snapshot;vm.runInContext("fundsTarget={userId:'user'};fundsSnapshot=snapshot;fundsDraft={requestId:'same-request'};setFundsLocked(true)",f.context);
 await f.el('submitFunds').onclick();
 assert.equal(vm.runInContext('fundsDraft===null',f.context),status===409);
 assert.equal(f.el('fundsAmount').disabled,status!==409);
 assert.match(f.el('fundsResult').textContent,status?/服务器已拒绝/:/按原申请重试/);
});

test('income display separates eligible, cooling and held funds',()=>{
 const {context}=setup();const text=context.incomeText({walletMinor:{withdrawable:'3000'},incomeMinor:{eligible:'1000',cooling:'1500',held:'500'}});
 assert.match(text,/交易收入总额 30.00/);assert.match(text,/可提现（也可交易） 10.00/);assert.match(text,/冷静期（不可交易\/提现） 15.00/);assert.match(text,/风险冻结（不可交易\/提现） 5.00/);
});

test('platform configuration warns about placeholder contact and paused businesses',()=>{
 const {context,el}=setup();context.showControlNotice({support_wechat:'xxxxxxxxx',orders_open:false,withdrawals_open:true,settlements_open:true});
 assert.equal(el('controlNotice').hidden,false);assert.match(el('controlNotice').textContent,/管理员微信尚未配置/);assert.match(el('controlNotice').textContent,/下单及支付当前已暂停/);
 context.showControlNotice({support_wechat:'support123',orders_open:true,withdrawals_open:true,settlements_open:true});assert.equal(el('controlNotice').hidden,true);
});

test('configuration amounts use exact two-decimal points and reject unsafe input',()=>{
 const {context}=setup();assert.equal(context.parseControlAmount('100'),10000);assert.equal(context.parseControlAmount('10.01'),1001);assert.equal(context.parseControlAmount('0.01'),1);assert.equal(context.parseControlAmount('0'),0);
 for(const value of ['-10','1.001','1e3','Infinity','','100000000000000000000'])assert.throws(()=>context.parseControlAmount(value));
});

test('fee percentage accepts zero and two decimal places within supported range',()=>{
 const {context}=setup();assert.equal(context.parseFeePercent('15'),1500);assert.equal(context.parseFeePercent('0'),0);assert.equal(context.parseFeePercent('12.34'),1234);
 for(const value of ['-1','50.01','1.001','1e2',''])assert.throws(()=>context.parseFeePercent(value));
});


test('automatic attention marks accounting and review queues independently',async()=>{
 const {context,el,respond}=setup();el('token').value='test-administrator-token';const work=context.loadAttention();respond({withdrawals:'2',complaints:'0',risks:'1',accounting:{ok:false,hasIssues:true,sourceReviewRequired:false,checkedAt:'2026-10-17T00:00:00Z'}});await work;
 assert.equal(el('[data-attention="withdrawals"]').hidden,false);assert.equal(el('[data-attention="complaints"]').hidden,true);assert.equal(el('[data-attention="risks"]').hidden,false);assert.equal(el('[data-attention="audit"]').textContent,'!');
});

test('admin GET timeout is bounded and never replays a request',async()=>{const f=setup();f.el('token').value='test-token';const work=f.context.api('/orders');const failure=assert.rejects(work,/读取超时/);const timeout=[...f.timers.values()].find(t=>t.ms===15000);assert.ok(timeout);timeout.fn();await failure;assert.equal(f.requests(),1);assert.equal(f.timers.size,0);});
test('running accounting displays a pending state and schedules only a bounded follow-up',async()=>{const f=setup();f.el('token').value='test-token';const work=f.context.loadAttention();f.respond({withdrawals:'0',complaints:'0',risks:'0',accounting:{ok:false,running:true,unavailable:true,checkedAt:null}});await work;assert.equal(f.el('[data-attention="audit"]').hidden,true);assert.match(f.el('accountingAutoState').textContent,/进行中/);assert.equal([...f.timers.values()].filter(t=>t.ms===5000).length,1);});
test('logout clears accounting summaries, dashboard cards and cached exports',()=>{const f=setup();f.el('token').value='test-token';f.el('accountingAutoState').textContent='最近自动对账通过';f.el('overviewNote').textContent='private summary';f.el('overviewCards').children=['private card'];f.el('platformTotals').children=['private total'];f.el('logout').onclick();assert.match(f.el('accountingAutoState').textContent,/已退出/);assert.equal(f.el('overviewNote').textContent,'');assert.equal(f.el('overviewCards').children.length,0);assert.equal(f.el('platformTotals').children.length,0);});
test('manual accounting failure replaces an earlier passing state immediately',async()=>{const f=setup();f.el('token').value='test-token';f.el('accountingAutoState').textContent='最近自动对账通过';const work=f.el('integrity').onclick();assert.match(f.el('accountingAutoState').textContent,/进行中/);const timeout=[...f.timers.values()].find(t=>t.ms===30000);assert.ok(timeout);timeout.fn();await work;assert.match(f.el('accountingAutoState').textContent,/未完成/);assert.equal(f.el('[data-attention="audit"]').textContent,'?');assert.equal(f.el('integrity').disabled,false);assert.equal(f.requests(),1);});

test('invalidating a session releases an active manual check button for the next login',async()=>{const f=setup();f.el('token').value='test-token';const first=f.el('integrity').onclick();f.context.invalidateAdminRequests();await first;assert.equal(f.el('integrity').disabled,false);const second=f.el('integrity').onclick();assert.equal(f.requests(),2);[...f.timers.values()].find(t=>t.ms===30000).fn();await second;assert.equal(f.el('integrity').disabled,false);});
test('an older automatic pass cannot replace a newer manual failure',async()=>{const f=setup();f.el('token').value='test-token';const attention=f.context.loadAttention(),manual=f.el('integrity').onclick();[...f.timers.values()].find(t=>t.ms===30000).fn();await manual;f.respondAt(0,{withdrawals:'0',complaints:'0',risks:'0',accounting:{ok:true,checkedAt:'2026-10-18T00:00:00Z'}});await attention;assert.match(f.el('accountingAutoState').textContent,/检查未完成，尚不能判断是否异常/);assert.equal(f.el('[data-attention="audit"]').textContent,'?');});

test('loading or failed order filters cannot export the previous page',async()=>{const f=setup();let downloads=0;f.context.URLSearchParams=URLSearchParams;f.context.Blob=class{};f.context.URL={createObjectURL(){downloads++;return 'blob:test';},revokeObjectURL(){}};f.el('token').value='test-token';vm.runInContext("exportOrders=[{orderCode:'MM000001',title:'previous customer'}]",f.context);f.el('orderSearch').value='different customer';const work=f.context.loadOrders();f.el('exportOrderPage').onclick();assert.equal(downloads,0);[...f.timers.values()].find(t=>t.ms===15000).fn();await work;f.el('exportOrderPage').onclick();assert.equal(downloads,0);});

test('failed business jobs remain visible even when accounting passes',async()=>{const f=setup();f.el('token').value='test-token';const work=f.context.loadAttention();f.respond({withdrawals:'0',complaints:'0',risks:'0',jobs:'3',accounting:{ok:true}});await work;assert.equal(f.el('jobAttention').hidden,false);assert.match(f.el('jobAttention').textContent,/3/);f.el('logout').onclick();assert.equal(f.el('jobAttention').hidden,true);});

test('order exports require the successful page snapshot to match current filters',()=>{const f=setup();let downloads=0;f.context.Blob=class{};f.context.URL={createObjectURL(){downloads++;return 'blob:test';},revokeObjectURL(){}};vm.runInContext("exportOrders=[{orderCode:'MM000001',title:'current page'}];exportOrdersKey=currentOrderListKey()",f.context);f.el('exportOrderPage').onclick();assert.equal(downloads,1);f.el('orderSearch').value='other customer';f.el('exportOrderPage').onclick();assert.equal(downloads,1);});

const closureReview={canClose:true,closed:false,canRestore:false,accountVersion:'0',closedAt:null,userCode:'U000001',nickname:'测试',balancesMinor:{eligible:'0'},orders:[],blockers:[],totalOrders:0,activeOrders:0,pendingWithdrawals:0};
test('closure inline validation and submission use reviewed identity without native prompts',async()=>{
 const f=setup();let sent;f.context.api=async(path,body)=>{if(body){sent={path,body};return {userCode:'U000001'};}return closureReview;};f.context.loadOperations=async()=>{};f.context.loadAttention=async()=>{};
 await f.context.openAccountClosure({userId:'user'});assert.equal(f.el('reportDialog').open,true);
 await f.el('confirmCloseAccount').onclick();assert.equal(sent,undefined);assert.match(f.el('closureResult').textContent,/核验/);
 f.el('closureReason').value='已核验用户本人注销申请';f.el('closureVerified').checked=true;await f.el('confirmCloseAccount').onclick();
 assert.equal(sent.path,'/users/user/close');assert.equal(sent.body.expectedUserCode,'U000001');assert.equal(sent.body.identityVerified,true);assert.equal(sent.body.expectedAccountVersion,'0');assert.match(f.el('closureResult').textContent,/已注销/);
});
test('late closure reviews cannot replace another user or restore private data after logout',async()=>{
 const f=setup();const pending=[];f.context.api=()=>new Promise(resolve=>pending.push(resolve));
 const first=f.context.openAccountClosure({userId:'first'}),second=f.context.openAccountClosure({userId:'second'});
 pending[1]({...closureReview,userCode:'U000002'});await second;pending[0](closureReview);await first;assert.match(f.el('report').textContent,/U000002/);
 const late=f.context.openAccountClosure({userId:'late'});f.el('logout').onclick();pending[2](closureReview);await late;assert.equal(f.el('report').textContent,'');assert.equal(f.el('closureReason').value,'');assert.equal(f.el('reportDialog').open,false);
});
test('closure unknown results remain visible with review and same-action retry',async()=>{
 const f=setup();let calls=0;f.context.api=async(path,body)=>{if(body){calls++;throw Error('network interrupted');}return closureReview;};await f.context.openAccountClosure({userId:'user'});f.el('closureReason').value='已核验用户本人注销申请';f.el('closureVerified').checked=true;
 await f.el('confirmCloseAccount').onclick();assert.match(f.el('closureResult').textContent,/结果未确认/);assert.equal(f.el('confirmCloseAccount').disabled,false);await f.el('confirmCloseAccount').onclick();assert.equal(calls,2);
});
test('fund correction requires one explanation, optional reference and one readable confirmation',async()=>{
 const f=setup(),snapshot={userCode:'U000001',incomeMinor:'1000',freeMinor:'1000',lots:[],corrections:[]};let sent,confirmations=0;f.context.crypto={randomUUID:()=> 'unique-internal-id'};f.context.confirm=text=>{confirmations++;assert.match(text,/调整前.*10.00/);assert.match(text,/调整后.*11.50/);return true;};f.context.api=async(path,body)=>{if(body){sent=body;return {code:'AD1',beforeMinor:'1000',afterMinor:'1150'};}return snapshot;};f.context.loadOperations=async()=>{};
 f.context.snapshot=snapshot;vm.runInContext("fundsTarget={userId:'user'};fundsSnapshot=snapshot",f.context);f.el('fundsAmount').value='1.50';f.el('fundsReason').value='核验真实资金来源后纠正';f.el('fundsVerified').checked=true;await f.el('submitFunds').onclick();
 assert.equal(confirmations,1);assert.equal(sent.amountMinor,150);assert.equal(sent.evidence,sent.reason);assert.equal(sent.externalReference,'MANUAL:unique-internal-id');assert.equal(sent.requestId,'unique-internal-id');
});

test('fund correction retry preserves original request id and generated internal reference',async()=>{
 const f=setup(),snapshot={userCode:'U000001',incomeMinor:'1000',freeMinor:'1000',lots:[],corrections:[]};let ids=0;const bodies=[];f.context.crypto={randomUUID:()=> 'request-'+(++ids)};f.context.confirm=()=>true;f.context.api=async(path,body)=>{if(body){bodies.push({...body});throw Error('unknown');}return snapshot;};f.context.snapshot=snapshot;vm.runInContext("fundsTarget={userId:'user'};fundsSnapshot=snapshot",f.context);f.el('fundsAmount').value='1';f.el('fundsReason').value='核验真实资金后纠正余额';f.el('fundsVerified').checked=true;
 await f.el('submitFunds').onclick();await f.el('submitFunds').onclick();assert.equal(ids,1);assert.deepEqual(bodies[0],bodies[1]);assert.equal(bodies[0].externalReference,'MANUAL:request-1');
});
test('invalidating authentication clears account dialogs and prevents old inline closure submission',async()=>{
 const f=setup();let mutations=0;f.context.api=async(path,body)=>{if(body)mutations++;return closureReview;};await f.context.openAccountClosure({userId:'user'});f.el('closureReason').value='已核验用户本人申请';f.el('closureVerified').checked=true;f.context.invalidateAdminRequests();await f.el('confirmCloseAccount').onclick();assert.equal(mutations,0);assert.equal(f.el('closureReason').value,'');assert.equal(f.el('reportDialog').open,false);
});
test('logout during fund snapshot refresh cannot repopulate correction result',async()=>{
 const f=setup(),snapshot={userCode:'U000001',incomeMinor:'1000',freeMinor:'1000',lots:[],corrections:[]};let release,refreshStarted;const ready=new Promise(resolve=>refreshStarted=resolve);f.context.api=async(path,body)=>{if(body)return {code:'PRIVATE',beforeMinor:'1000',afterMinor:'1100'};refreshStarted();return new Promise(resolve=>release=resolve);};f.context.snapshot=snapshot;vm.runInContext("fundsTarget={userId:'user'};fundsSnapshot=snapshot;fundsDraft={requestId:'same-request'}",f.context);const work=f.el('submitFunds').onclick();await ready;f.el('logout').onclick();release(snapshot);await work;assert.equal(f.el('fundsResult').textContent,'');assert.equal(f.el('fundsSummary').textContent,'');
});

test('closure server rejection stays in dialog and requires a fresh review',async()=>{
 const f=setup();let closeCalls=0,blocked=false;f.context.api=async(path,body)=>{if(body){closeCalls++;blocked=true;throw Object.assign(Error('存在未结束订单'),{status:409});}return {...closureReview,canClose:!blocked,blockers:blocked?['存在未结束订单']:[]};};await f.context.openAccountClosure({userId:'user'});f.el('closureReason').value='已核验用户本人注销申请';f.el('closureVerified').checked=true;await f.el('confirmCloseAccount').onclick();assert.match(f.el('closureResult').textContent,/存在未结束订单/);assert.equal(f.el('confirmCloseAccount').hidden,true);await f.el('confirmCloseAccount').onclick();assert.equal(closeCalls,1);await f.el('reviewCloseAccount').onclick();assert.match(f.el('report').textContent,/阻塞原因/);assert.match(f.el('report').textContent,/存在未结束订单/);assert.equal(f.el('closureFields').hidden,true);
});

test('closing an in-flight closure submission releases review button for the next review',async()=>{
 const f=setup();let release,reads=0;f.context.api=async(path,body)=>{if(body)return new Promise(resolve=>release=resolve);reads++;if(reads>1)throw Error('read failed');return closureReview;};await f.context.openAccountClosure({userId:'user'});f.el('closureReason').value='已核验用户本人注销申请';f.el('closureVerified').checked=true;const post=f.el('confirmCloseAccount').onclick();assert.equal(f.el('reviewCloseAccount').disabled,true);f.el('closeReport').onclick();await f.context.openAccountClosure({userId:'user'});assert.equal(f.el('reviewCloseAccount').disabled,false);assert.match(f.el('closureResult').textContent,/审查未完成/);release({userCode:'U000001'});await post;assert.equal(f.el('reviewCloseAccount').disabled,false);await f.el('reviewCloseAccount').onclick();assert.equal(reads,3);
});
test('escape cancels pending closure review without restoring report or reopening dialog',async()=>{
 const f=setup();let release;f.context.api=()=>new Promise(resolve=>release=resolve);const review=f.context.openAccountClosure({userId:'user'});assert.equal(f.el('reportDialog').open,true);assert.equal(typeof f.el('reportDialog').listeners.cancel,'function');f.el('reportDialog').listeners.cancel();f.el('reportDialog').close();release(closureReview);await review;assert.equal(f.el('reportDialog').open,false);assert.equal(f.el('report').textContent,'');assert.equal(f.el('confirmCloseAccount').hidden,true);assert.equal(f.el('closureReason').value,'');
});

test('closed account review restores only after identity verification and preserves restoration warnings',async()=>{
 const f=setup(),closed={...closureReview,closed:true,canClose:false,canRestore:true,accountVersion:'1',closedAt:'2026-10-18T00:00:00Z'};let sent;f.context.crypto={randomUUID:()=> 'restore-uuid'};f.context.api=async(path,body)=>{if(body){sent={path,body};return {ok:true,userCode:'U000001'};}return closed;};f.context.loadOperations=async()=>{};f.context.loadAttention=async()=>{};
 await f.context.openAccountClosure({userId:'user',closed:true});assert.equal(f.el('confirmCloseAccount').hidden,false);assert.match(f.el('confirmCloseAccount').textContent,/恢复/);assert.match(f.el('report').textContent,/商品.*下架/);assert.match(f.el('report').textContent,/风险限制.*保留/);assert.match(f.el('report').textContent,/微信.*登录/);
 f.el('closureReason').value='核实本人申请恢复原账户';await f.el('confirmCloseAccount').onclick();assert.equal(sent,undefined);f.el('closureVerified').checked=true;await f.el('confirmCloseAccount').onclick();assert.equal(sent.path,'/users/user/restore');assert.equal(sent.body.requestId,'restore-uuid');assert.equal(sent.body.expectedAccountVersion,'1');assert.equal(sent.body.expectedUserCode,'U000001');assert.equal(sent.body.identityVerified,true);assert.match(f.el('closureResult').textContent,/已恢复/);
});
test('uncertain account restoration retries one UUID and keeps the reviewed account version',async()=>{
 const f=setup();let ids=0;const bodies=[];f.context.crypto={randomUUID:()=> 'restore-'+(++ids)};f.context.api=async(path,body)=>{if(body){bodies.push({...body});throw Error('network interrupted');}return {...closureReview,closed:true,canClose:false,canRestore:true,accountVersion:'1'};};await f.context.openAccountClosure({userId:'user'});f.el('closureReason').value='核实本人申请恢复原账户';f.el('closureVerified').checked=true;await f.el('confirmCloseAccount').onclick();assert.match(f.el('closureResult').textContent,/恢复结果未确认/);await f.el('confirmCloseAccount').onclick();assert.equal(ids,1);assert.equal(bodies.length,2);assert.deepEqual(bodies[0],bodies[1]);assert.equal(bodies[0].expectedAccountVersion,'1');
});
test('late restoration completion cannot change a different account review',async()=>{
 const f=setup();let release;f.context.crypto={randomUUID:()=> 'restore-uuid'};f.context.api=async(path,body)=>body?new Promise(resolve=>release=resolve):({...closureReview,userCode:path.includes('/other/')?'U000002':'U000001',closed:true,canClose:false,canRestore:true,accountVersion:'1'});await f.context.openAccountClosure({userId:'user'});f.el('closureReason').value='核实本人申请恢复原账户';f.el('closureVerified').checked=true;const pending=f.el('confirmCloseAccount').onclick();f.el('closeReport').onclick();await f.context.openAccountClosure({userId:'other'});release({ok:true,userCode:'U000001'});await pending;assert.match(f.el('report').textContent,/U000002/);assert.equal(f.el('closureResult').textContent,'');assert.equal(f.el('confirmCloseAccount').hidden,false);
});

test('user role filtering preserves search, resets pagination and requests the selected view',async()=>{
 const f=setup(),paths=[];f.context.URLSearchParams=URLSearchParams;f.context.api=async path=>{paths.push(path);return {items:[],hasMore:false};};f.el('usersSearch').value='U000001';f.el('usersRole').value='buyer';vm.runInContext('operationPages.users=3',f.context);await f.el('usersRole').onchange();let params=new URLSearchParams(paths.at(-1).split('?')[1]);assert.equal(params.get('role'),'buyer');assert.equal(params.get('page'),'0');assert.equal(params.get('search'),'U000001');f.el('usersRole').value='seller';await f.el('usersRole').onchange();params=new URLSearchParams(paths.at(-1).split('?')[1]);assert.equal(params.get('role'),'seller');assert.equal(params.get('search'),'U000001');
});
test('user activity summary follows buyer and seller views without treating roles as exclusive',()=>{
 const f=setup(),item={orderSummary:{total:7,active:2,complaints:1,bought:4,sold:3},productCount:5};f.el('usersRole').value='buyer';assert.match(f.context.userActivityText(item),/购买订单 4/);assert.doesNotMatch(f.context.userActivityText(item),/卖出订单/);f.el('usersRole').value='seller';assert.match(f.context.userActivityText(item),/卖出订单 3/);assert.match(f.context.userActivityText(item),/发布商品 5/);f.el('usersRole').value='all';assert.match(f.context.userActivityText(item),/购买订单 4/);assert.match(f.context.userActivityText(item),/卖出订单 3/);
});
test('an old user role response cannot overwrite a newly selected view',async()=>{
 const f=setup(),pending=[];f.context.URLSearchParams=URLSearchParams;f.context.api=path=>new Promise(resolve=>pending.push({path,resolve}));f.el('usersRole').value='buyer';const work=f.context.loadOperations('users');f.el('usersRole').value='seller';f.el('usersRole').onchange();pending[0].resolve({items:[],hasMore:true});await new Promise(resolve=>setImmediate(resolve));assert.equal(pending.length,2);assert.match(pending[1].path,/role=seller/);assert.notEqual(f.el('usersPage').textContent,'第 1 页');pending[1].resolve({items:[],hasMore:false});await work;assert.equal(f.el('usersPage').textContent,'第 1 页');assert.equal(f.el('usersNext').disabled,true);
});

test('cancellation limit controls render all three zero-capable fields and save the values',async()=>{
 const f=setup(),created=[];f.context.document.createElement=()=>{const node={children:[],append(...items){this.children.push(...items);},setAttribute(){}};created.push(node);return node;};f.context.document.getElementById=id=>created.find(node=>node.id===id)||f.el(id);f.context.controls={cancel_limit:0,cancel_window_minutes:0,cancel_block_minutes:0,withdraw_fee_bps:0};vm.runInContext("for(const key of Object.keys(settingNames)){if(!(key in controls))controls[key]=key==='support_wechat'?'support123':key.endsWith('_open')?true:1;}controlState=controls;renderControls()",f.context);
 for(const key of ['cancel_limit','cancel_window_minutes','cancel_block_minutes']){const input=created.find(node=>node.id==='control_'+key);assert.ok(input,key);assert.equal(input.type,'number');assert.equal(input.min,'0');assert.equal(input.value,0);assert.match(created.find(node=>node.id==='help_'+key).textContent,/0.*关闭/);}
 assert.ok(created.some(node=>node.textContent==='取消订单限制'));let saved;f.context.confirm=()=>true;f.context.api=async(path,body)=>{saved=body;return f.context.controls;};await f.el('saveControls').onclick();assert.equal(saved.cancel_limit,0);assert.equal(saved.cancel_window_minutes,0);assert.equal(saved.cancel_block_minutes,0);
});
