process.env.COMMISSION_TEMPLATE_ID='TEST_COMMISSION_TEMPLATE_001';
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated mini_market_integration_test database');
const {pool,transaction}=await import('../../server/src/db.js');
const {createCommissionService}=await import('../../server/src/commissions.js');
const {acceptLegalFixture}=await import('./legal-fixture.mjs');
const {cancel,pay,ship,receipt,dispute,resolveDispute,processDueOrders}=await import('../../server/src/orders.js');
const {entry,lockWallets}=await import('../../server/src/money.js');
const {createMessaging}=await import('../../server/src/messaging.js');
const {fail,requireId,requireProfile,idempotent}=await import('../../server/src/security.js');
const api=createCommissionService({moderate:async()=> 'visible'});
const original=(await pool.query('SELECT * FROM commission_settings WHERE id=1')).rows[0];
const fixtureUsers=[];
after(async()=>{await pool.query('UPDATE commission_settings SET max_active=$1,max_hours=$2,revision=revision+1 WHERE id=1',[original.max_active,original.max_hours]);await pool.query('UPDATE users SET phone_verified_at=NULL WHERE id=ANY($1::uuid[]) AND phone_ciphertext IS NULL',[fixtureUsers]);await pool.end();});
const key=()=>randomUUID();
async function person(){const id=randomUUID();fixtureUsers.push(id);await pool.query("INSERT INTO users(id,openid,nickname,created_at,phone_verified_at) VALUES($1::uuid,$1::text,'悬赏测试',now()-interval '60 days',now())",[id]);await pool.query('INSERT INTO wallets(user_id) VALUES($1)',[id]);return transaction(db=>acceptLegalFixture(db,{id,nickname:'悬赏测试'}));}
const body=type=>({type,title:'寻找游戏伙伴',description:'站内沟通后自行上架购买',hours:24,quantity:1,details:{timeRequirement:'晚八点',people:2}});
async function create(owner,type='monster'){return api.create(owner,body(type),key());}

test('blank claim quote uses employer budget; explicit offers and negotiable budgets remain supported',async()=>{
 const owner=await person(),seller=await person(),c=await api.create(owner,{...body('other'),budgetMinor:1234},key());await api.claim(seller,c.id,{note:'按原价接单',quoteMinor:null},key());assert.equal((await api.detail(owner,c.id)).response.quoteMinor,1234);
 await api.respond(seller,c.id,{note:'另报价格',quoteMinor:1500});assert.equal((await api.detail(owner,c.id)).response.quoteMinor,1500);await api.respond(seller,c.id,{note:'恢复原价',quoteMinor:null});assert.equal((await api.detail(owner,c.id)).response.quoteMinor,1234);
 const negotiable=await create(owner);await api.claim(seller,negotiable.id,{note:'价格沟通',quoteMinor:null},key());assert.equal((await api.detail(owner,negotiable.id)).response.quoteMinor,null);
});
test('owner cancellation removes claimant edit and withdrawal capabilities on a fresh read',async()=>{const owner=await person(),seller=await person(),c=await create(owner);await api.claim(seller,c.id,{note:'接单'},key());await api.action(owner,c.id,{action:'cancel'});const closed=await api.detail(seller,c.id);assert.equal(closed.status,'cancelled');assert.equal(closed.canWithdraw,false);assert.equal(closed.canBuy,false);assert.equal(closed.canCancel,false);});

test('commission subscription is owner-scoped, grant-idempotent, sent once and supports late authorization',async t=>{
 const beforeId=process.env.WECHAT_APP_ID,beforeSecret=process.env.WECHAT_APP_SECRET;process.env.WECHAT_APP_ID='isolated';process.env.WECHAT_APP_SECRET='isolated';t.after(()=>{if(beforeId===undefined)delete process.env.WECHAT_APP_ID;else process.env.WECHAT_APP_ID=beforeId;if(beforeSecret===undefined)delete process.env.WECHAT_APP_SECRET;else process.env.WECHAT_APP_SECRET=beforeSecret;});
 const {acceptCommissionSubscription,commissionTemplate,createCommissionReminderProcessor}=await import('../../server/src/commissionReminders.js');const owner=await person(),seller=await person(),c=await create(owner),grant={templateId:commissionTemplate,grantKey:key()};
 await assert.rejects(acceptCommissionSubscription(seller,c.id,grant),e=>e.status===403);await acceptCommissionSubscription(owner,c.id,grant);await acceptCommissionSubscription(owner,c.id,grant);assert.equal((await pool.query('SELECT granted FROM commission_notification_consents WHERE commission_id=$1',[c.id])).rows[0].granted,1);
 const request=key();await api.claim(seller,c.id,{note:'我来接单'},request);await api.claim(seller,c.id,{note:'我来接单'},request);assert.equal((await pool.query('SELECT count(*)::int n FROM commission_notification_tasks WHERE commission_id=$1',[c.id])).rows[0].n,1);
 const visible=await api.detail(owner,c.id);await api.moderate(c.id,{action:'approve',reason:'复核仍正常',revision:visible.revision},'isolated-admin');
 const sent=[];const processor=createCommissionReminderProcessor({pool,transaction,client:{request:async(path,m)=>sent.push(m)}});await processor();await processor();assert.equal(sent.filter(m=>m.page.endsWith(c.id)).length,1);assert.equal(sent.find(m=>m.page.endsWith(c.id)).data.thing1.value,c.title);
 const late=await create(owner);await api.claim(seller,late.id,{note:'可以接'},key());await processor();assert.equal((await pool.query('SELECT error_code FROM commission_notification_tasks WHERE commission_id=$1',[late.id])).rows[0].error_code,'NO_AUTH');await acceptCommissionSubscription(owner,late.id,{...grant,grantKey:key()});await processor();assert.equal(sent.filter(m=>m.page.endsWith(late.id)).length,1);
 const uncertain=await create(owner);await acceptCommissionSubscription(owner,uncertain.id,{...grant,grantKey:key()});await api.claim(seller,uncertain.id,{note:'可以接'},key());let attempts=0;const unknown=createCommissionReminderProcessor({pool,transaction,client:{request:async()=>{attempts++;throw Error('timeout');}}});await unknown();await unknown();assert.equal(attempts,1);assert.equal((await pool.query('SELECT status FROM commission_notification_tasks WHERE commission_id=$1',[uncertain.id])).rows[0].status,'unknown');
 const raced=await create(owner);await api.claim(seller,raced.id,{note:'同时授权'},key());let resume,entered;const started=new Promise(r=>entered=r),pause=new Promise(r=>resume=r);let held=false;
 const racing=createCommissionReminderProcessor({pool,transaction:action=>transaction(db=>action({query:async(sql,args)=>{const result=await db.query(sql,args);if(!held&&sql.startsWith('UPDATE commission_notification_consents SET used=')){held=true;entered();await pause;}return result;}})),client:{request:async(path,m)=>sent.push(m)}});
 const pending=racing();await started;const consent=acceptCommissionSubscription(owner,raced.id,{...grant,grantKey:key()});resume();await Promise.all([pending,consent]);await processor();assert.equal(sent.filter(m=>m.page.endsWith(raced.id)).length,1);
 const legacy=await create(owner);await api.claim(seller,legacy.id,{note:'原有接单'},key());await pool.query('DELETE FROM commission_notification_tasks WHERE commission_id=$1',[legacy.id]);await pool.query('UPDATE commissions SET claim_revision=0 WHERE id=$1',[legacy.id]);await acceptCommissionSubscription(owner,legacy.id,{...grant,grantKey:key()});await processor();assert.equal(sent.filter(m=>m.page.endsWith(legacy.id)).length,1);
});
test('all three types publish for free, identical content is allowed, replay is idempotent',async()=>{
 const u=await person();for(const type of ['monster','companion','other']){const r=await create(u,type);assert.equal(r.type,type);assert.equal(r.status,'open');}
 const request=key(),first=await api.create(u,body('monster'),request),again=await api.create(u,body('monster'),request);assert.equal(first.id,again.id);
 assert.equal((await pool.query('SELECT count(*)::int n FROM commissions WHERE owner_id=$1',[u.id])).rows[0].n,4);
 assert.equal((await pool.query('SELECT count(*)::int n FROM orders WHERE buyer_id=$1',[u.id])).rows[0].n,0);
 assert.deepEqual((await pool.query('SELECT spendable::text,withdrawable::text FROM wallets WHERE user_id=$1',[u.id])).rows[0],{spendable:'0',withdrawable:'0'});
});
test('concurrent shared five-slot quota, lower limits and expired/cancelled release work',async()=>{
 await pool.query('UPDATE commission_settings SET max_active=5,max_hours=168 WHERE id=1');const u=await person();
 const all=await Promise.allSettled(Array.from({length:8},(_,i)=>create(u,['monster','companion','other'][i%3])));
 assert.equal(all.filter(x=>x.status==='fulfilled').length,5);
 await pool.query('UPDATE commission_settings SET max_active=2 WHERE id=1');await assert.rejects(create(u),/上限/);
 await pool.query("UPDATE commissions SET expires_at=now()-interval '1 hour' WHERE owner_id=$1",[u.id]);
 await create(u);await create(u);await assert.rejects(create(u),/上限/);
 const row=(await pool.query("SELECT id FROM commissions WHERE owner_id=$1 AND expires_at>now() LIMIT 1",[u.id])).rows[0];await api.action(u,row.id,{action:'cancel'});await create(u);
 await pool.query('UPDATE commission_settings SET max_active=5 WHERE id=1');
});
test('only one concurrent claimant succeeds, both get exactly one visibly-system notice, replay adds none',async()=>{
 const owner=await person(),a=await person(),b=await person(),c=await create(owner),req=key();
 const result=await Promise.allSettled([api.claim(a,c.id,{note:'我可以',quoteMinor:null},req),api.claim(b,c.id,{note:'我也可以'},key())]);
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1);const winner=result[0].status==='fulfilled'?a:b;
 if(winner===a)await api.claim(a,c.id,{note:'我可以',quoteMinor:null},req);
 const rows=(await pool.query('SELECT * FROM messages WHERE commission_id=$1 ORDER BY id',[c.id])).rows;assert.equal(rows.length,2);assert.ok(rows.every(r=>r.message_kind==='commission_system'));assert.deepEqual(new Set(rows.map(r=>r.recipient_id)),new Set([owner.id,winner.id]));
 assert.equal((await api.detail(owner,c.id)).status,'in_progress');assert.equal((await pool.query('SELECT count(*)::int n FROM orders WHERE buyer_id=$1',[owner.id])).rows[0].n,0);
});
test('self-claim, expiry, other-user edits and closed public details are rejected',async()=>{
 const o=await person(),a=await person(),b=await person(),c=await create(o);
 await assert.rejects(api.claim(o,c.id,{note:'自己接'},key()),/自己/);
 await assert.rejects(api.action(b,c.id,{action:'cancel'}),e=>e.status===403);
 await pool.query("UPDATE commissions SET expires_at=now()-interval '1 second' WHERE id=$1",[c.id]);
 await assert.rejects(api.claim(a,c.id,{note:'已晚'},key()),/过期/);assert.equal((await api.detail(null,c.id)).status,'expired');
 const p=await create(o);await api.moderate(p.id,{action:'hide',reason:'隔离违规测试',revision:String(p.revision)},'isolated');await assert.rejects(api.detail(null,p.id),e=>e.status===404);assert.equal((await api.detail(o,p.id)).moderation,'hidden');
});
test('claim can change quote or withdraw before trading; another user can then claim',async()=>{
 const o=await person(),a=await person(),b=await person(),c=await create(o);await api.claim(a,c.id,{note:'先聊'},key());
 await api.respond(a,c.id,{note:'修改报价',quoteMinor:123});assert.equal((await api.detail(o,c.id)).response.quoteMinor,123);
 await assert.rejects(api.respond(b,c.id,{note:'冒用'}),e=>e.status===403);
 await api.action(a,c.id,{action:'withdraw'});assert.equal((await api.detail(o,c.id)).status,'open');await api.claim(b,c.id,{note:'我来'},key());assert.equal((await api.detail(o,c.id)).claimant.userId,b.id);
});
test('every type uses real checkout with current price and seller, while active orders block cancellation',async()=>{
 for(const type of ['monster','companion','other']){
 const owner=await person(),seller=await person(),bad=await person(),c=await create(owner,type);await api.claim(seller,c.id,{note:'沟通后上架'},key());
 const g=randomUUID(),wrong=randomUUID();for(const [id,s]of[[g,seller],[wrong,bad]])await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'委托商品','其他',100,5,'[]')",[id,s.id]);
 await assert.rejects(api.checkout(owner,c.id,{goodId:wrong,expectedPriceMinor:100},key()),/接单人/);
 await assert.rejects(api.checkout(owner,c.id,{goodId:g,expectedPriceMinor:101},key()),/价格/);
 const req=key(),order=await api.checkout(owner,c.id,{goodId:g,expectedPriceMinor:100},req);assert.equal(order.order.status,'PENDING_PAYMENT');assert.equal((await api.checkout(owner,c.id,{goodId:g,expectedPriceMinor:100},req)).order.id,order.order.id);
 await assert.rejects(api.action(owner,c.id,{action:'cancel'}),/订单/);await assert.rejects(api.action(seller,c.id,{action:'withdraw'}),/订单/);
 assert.equal((await pool.query('SELECT active_count FROM commission_order_totals WHERE commission_id=$1',[c.id])).rows[0].active_count,1);
 await cancel(owner,order.order.id);assert.equal((await pool.query('SELECT active_count FROM commission_order_totals WHERE commission_id=$1',[c.id])).rows[0].active_count,0);
 await api.action(owner,c.id,{action:'cancel'});assert.equal((await api.detail(owner,c.id)).status,'cancelled');
 }
});
test('admin settings are versioned and apply immediately without removing old commissions',async()=>{
 const current=await api.settings();const next=await api.saveSettings({maxActive:0,maxHours:72,revision:current.revision},'isolated');assert.equal(next.maxHours,72);
 const u=await person();await assert.rejects(create(u),/上限|暂停/);await assert.rejects(api.saveSettings({maxActive:5,maxHours:168,revision:current.revision},'isolated'),e=>e.status===409);
 await api.saveSettings({maxActive:5,maxHours:168,revision:next.revision},'isolated');
});
test('withdrawn claimants cannot see a later claimants private orders',async()=>{
 const owner=await person(),a=await person(),b=await person(),c=await create(owner);
 await api.claim(a,c.id,{note:'先接'},key());await api.action(a,c.id,{action:'withdraw'});await api.claim(b,c.id,{note:'后来接'},key());
 const g=randomUUID();await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'隐私测试商品','其他',100,1,'[]')",[g,b.id]);
 const result=await api.checkout(owner,c.id,{goodId:g,expectedPriceMinor:100},key());
 assert.equal((await api.detail(a,c.id)).orders.length,0);assert.equal((await api.detail(owner,c.id)).orders[0].id,result.order.id);
});
test('each party sees only their addressed system card, normal chat and read acknowledgement still work',async()=>{
 const owner=await person(),seller=await person(),c=await create(owner);await api.claim(seller,c.id,{note:'我们私聊'},key());
 const messaging=createMessaging({pool,transaction,fail,requireId,requireProfile,idempotent});
 for(const [viewer,peer] of [[owner,seller],[seller,owner]]){const r=await messaging.conversationMessages(viewer,peer.id);assert.equal(r.items.length,1);assert.equal(r.items[0].kind,'commission_system');assert.equal(r.items[0].commissionId,c.id);await messaging.readMessages(viewer,peer.id,r.items[0].id);}
 assert.equal((await pool.query('SELECT count(*)::int n FROM messages WHERE commission_id=$1 AND read_at IS NULL',[c.id])).rows[0].n,0);
 const sent=await messaging.sendMessage(seller,{userId:owner.id,content:'你好，具体内容聊一下',message_kind:'commission_system',commission_id:c.id},key());assert.equal(sent.kind,undefined);assert.equal((await pool.query('SELECT message_kind FROM messages WHERE id=$1',[sent.id])).rows[0].message_kind,'user');
});
test('true paid/shipped/received orders complete commissions, refunds never count as completed',async()=>{
 const previous=process.env.CONSUMPTION_POINTS_ENABLED;process.env.CONSUMPTION_POINTS_ENABLED='true';
 try{for(const refund of [false,true]){
  const owner=await person(),seller=await person(),c=await create(owner,'other');await api.claim(seller,c.id,{note:'协商一致上架'},key());
  await transaction(async db=>{await lockWallets(db,[owner.id]);await db.query("INSERT INTO point_sources(id,user_id,ledger_kind,reference,consumption,income,external_reference,verified_by,evidence_reference) VALUES($1,$2,'isolated-test-seed',$2,100,0,$3,'isolated-test','fixture')",[randomUUID(),owner.id,'commission-fixture:'+owner.id]);await entry(db,owner.id,'isolated-test-seed',owner.id,[100,0,0,0]);});
  const good=randomUUID();await pool.query("INSERT INTO goods(id,seller_id,name,category,price,stock,images) VALUES($1,$2,'真实履约流程','其他',100,1,'[]')",[good,seller.id]);const r=await api.checkout(owner,c.id,{goodId:good,expectedPriceMinor:100},key());
  await pay(owner,r.order.id,{paymentChoice:'CONSUMPTION'});assert.equal((await api.detail(owner,c.id)).status,'in_progress');await ship(seller,r.order.id,{});
  if(refund){await dispute(owner,r.order.id,{kind:'complaint',reason:'隔离测试真实售后'});await resolveDispute(r.order.id,'refund','隔离测试核实退款','isolated');assert.equal((await api.detail(owner,c.id)).activeOrders,1);await pool.query("UPDATE order_worker_schedule SET next_check_at='1900-01-01' WHERE order_id=$1",[r.order.id]);await processDueOrders({limit:1});assert.equal((await pool.query('SELECT status FROM orders WHERE id=$1',[r.order.id])).rows[0].status,'REFUNDED');const d=await api.detail(owner,c.id);assert.equal(d.completedOrders,0);assert.equal(d.activeOrders,0);await api.action(seller,c.id,{action:'withdraw'});}
  else{await receipt(owner,r.order.id);const d=await api.detail(owner,c.id);assert.equal(d.status,'completed');assert.equal(d.completedOrders,1);assert.equal(d.activeOrders,0);await pool.query('UPDATE commission_settings SET max_active=1 WHERE id=1');await create(owner);await pool.query('UPDATE commission_settings SET max_active=5 WHERE id=1');}
 }}finally{if(previous===undefined)delete process.env.CONSUMPTION_POINTS_ENABLED;else process.env.CONSUMPTION_POINTS_ENABLED=previous;}
});

