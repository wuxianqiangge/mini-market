import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pool} from '../../server/src/db.js';
import {lockWallets} from '../../server/src/money.js';
import {allocate,reserveWechatIncome} from '../../server/src/settlements.js';

if(new URL(process.env.DATABASE_URL||'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated test database');
after(()=>pool.end());
const lotId=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');

async function fixture(){
 const db=await pool.connect(),user=randomUUID(),reads=[],writes=[];
 try{
  // Copy current real column/check/unique definitions. Foreign keys and business
  // history are deliberately not copied; every row below belongs to this session.
  for(const sql of [
   'CREATE TEMP TABLE income_lots(LIKE public.income_lots INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)',
   'CREATE TEMP TABLE fund_allocations(LIKE public.fund_allocations INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)',
   'CREATE TEMP TABLE wechat_income_holds(LIKE public.wechat_income_holds INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)',
   'CREATE TEMP SEQUENCE allocation_test_ids',
   "ALTER TABLE fund_allocations ALTER COLUMN id SET DEFAULT nextval('pg_temp.allocation_test_ids')",
   'CREATE TEMP TABLE users(id uuid PRIMARY KEY,openid text)',
   'CREATE TEMP TABLE wallets(user_id uuid PRIMARY KEY,spendable bigint DEFAULT 0,withdrawable bigint DEFAULT 100000000)',
   'CREATE TEMP TABLE orders(id uuid PRIMARY KEY,buyer_id uuid,status text,paid_at timestamptz)',
   'CREATE TEMP TABLE wechat_payments(order_id uuid PRIMARY KEY,income_offset bigint,consumption_offset bigint DEFAULT 0)',
   "CREATE TEMP VIEW active_wechat_offsets AS SELECT p.order_id,o.buyer_id user_id,p.consumption_offset,p.income_offset FROM wechat_payments p JOIN orders o ON o.id=p.order_id WHERE o.status='PENDING_PAYMENT' AND o.paid_at IS NULL",
   'CREATE TEMP VIEW active_wechat_income_holds AS SELECT h.* FROM wechat_income_holds h JOIN active_wechat_offsets p ON p.order_id=h.order_id AND p.user_id=h.user_id',
   'CREATE INDEX ON income_lots(user_id,unlock_at,id) WHERE NOT held AND remaining>0',
   'CREATE INDEX ON wechat_income_holds(lot_id,order_id)',
   // Real production guards, including deferred cross-row hold validation.
   'CREATE TRIGGER allocation_maturity BEFORE INSERT ON fund_allocations FOR EACH ROW EXECUTE FUNCTION public.guard_income_use_maturity()',
   'CREATE TRIGGER hold_maturity BEFORE INSERT ON wechat_income_holds FOR EACH ROW EXECUTE FUNCTION public.guard_income_use_maturity()',
   'CREATE TRIGGER source_immutable BEFORE UPDATE ON income_lots FOR EACH ROW EXECUTE FUNCTION public.guard_income_lot_source()',
   'CREATE TRIGGER allocations_immutable BEFORE UPDATE OR DELETE ON fund_allocations FOR EACH ROW EXECUTE FUNCTION public.forbid_ledger_mutation()',
   'CREATE CONSTRAINT TRIGGER hold_totals AFTER INSERT ON wechat_income_holds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_wechat_holds()',
   'CREATE CONSTRAINT TRIGGER lot_holds AFTER UPDATE ON income_lots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_wechat_holds()'
  ])await db.query(sql);
  await db.query('INSERT INTO users VALUES($1,$2)',[user,'temporary-owner']);await db.query('INSERT INTO wallets(user_id) VALUES($1)',[user]);
  // This wrapper observes real database results; it does not synthesize any SQL
  // result, financial mutation, constraint outcome or locking behavior.
  const observed={query:async(sql,args)=>{const result=await db.query(sql,args);if(sql.startsWith('SELECT l.*'))reads.push({sql,args,returned:result.rows.length});if(/^(UPDATE income_lots|INSERT INTO fund_allocations|INSERT INTO wechat_income_holds)/.test(sql))writes.push({sql,rowCount:result.rowCount});return result;}};
  const transaction=async action=>{await db.query('BEGIN');try{await lockWallets(db,[user]);const result=await action(observed);await db.query('SET CONSTRAINTS ALL IMMEDIATE');await db.query('COMMIT');return result;}catch(error){await db.query('ROLLBACK');throw error;}};
  const seed=async(count,{amount=10,microseconds=false}={})=>db.query(`INSERT INTO income_lots(id,user_id,source_reference,source_kind,original_amount,remaining,unlock_at)
   SELECT ('10000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,$1,('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'sale-completed',$3,$3,
    '2020-01-01 00:00:00+00'::timestamptz+CASE WHEN $4 THEN CASE WHEN n<=35 THEN interval '1 microsecond' ELSE interval '2 microseconds' END ELSE interval '0 seconds' END
   FROM generate_series(1,$2) n`,[user,count,amount,microseconds]);
  const order=async(offset,{status='PENDING_PAYMENT'}={})=>{const id=randomUUID();await db.query('INSERT INTO orders(id,buyer_id,status) VALUES($1,$2,$3)',[id,user,status]);await db.query('INSERT INTO wechat_payments(order_id,income_offset) VALUES($1,$2)',[id,offset]);return id;};
  const totals=async()=>{const {rows}=await db.query('SELECT (SELECT sum(remaining)::text FROM income_lots) remaining,(SELECT count(*)::text FROM fund_allocations) allocations,(SELECT count(*)::text FROM wechat_income_holds) holds');return rows[0];};
  return {db,user,observed,reads,writes,transaction,seed,order,totals,close:()=>db.release(true)};
 }catch(error){db.release(true);throw error;}
}

test('ten thousand lots: one-point allocation reads and locks only one 32-row page',async()=>{
 const f=await fixture();try{
  await f.seed(10000);
  await f.transaction(async db=>{
   const roots=await allocate(db,f.user,1,'purchase',randomUUID());assert.equal(roots.length,1);assert.equal(roots[0].id,lotId(1));assert.equal(roots[0].amount,1);
   assert.equal(f.reads.length,1);assert.equal(f.reads[0].returned,32);assert.equal(f.writes.length,2);
   // Fresh private tuples have no other lockers. FOR UPDATE records this xid in
   // xmax; the updated first tuple has this xid in xmin instead. Count the union.
   const locked=(await f.db.query('SELECT count(*)::int n FROM income_lots WHERE xmax::text=pg_current_xact_id()::text OR xmin::text=pg_current_xact_id()::text')).rows[0].n;
   assert.equal(locked,32,'the other 9968 rows must remain untouched and unlocked');
  });
  assert.deepEqual(await f.totals(),{remaining:'99999',allocations:'1',holds:'0'});
 }finally{f.close();}
});

test('microsecond timestamps and equal-date ties retain stable keyset ordering across pages',async()=>{
 const f=await fixture();try{
  await f.seed(70,{amount:1,microseconds:true});
  // pg Date objects lose microseconds, so only the exact text cursor can safely
  // distinguish these two timestamp groups when crossing a page boundary.
  const dates=(await f.db.query('SELECT unlock_at FROM income_lots WHERE id=ANY($1::uuid[]) ORDER BY id',[[lotId(1),lotId(70)]])).rows;
  assert.equal(+dates[0].unlock_at,+dates[1].unlock_at);
  const roots=await f.transaction(db=>allocate(db,f.user,65,'purchase',randomUUID()));
  assert.deepEqual(roots.map(l=>l.id),Array.from({length:65},(_,i)=>lotId(i+1)));assert.equal(new Set(roots.map(l=>l.id)).size,65);
  assert.equal(f.reads.length,3);assert.ok(f.reads.every(r=>r.returned<=32));assert.equal(f.writes.length,6);
  assert.deepEqual(await f.totals(),{remaining:'5',allocations:'65',holds:'0'});
 }finally{f.close();}
});

test('zero, cooling, frozen and active occupied lots are excluded without skipping later pages',async()=>{
 const f=await fixture();try{
  await f.seed(100,{amount:1});
  // Initial fixture shaping precedes runtime assertions; immutable source fields
  // are changed only with the temporary source guard explicitly disabled.
  await f.db.query('ALTER TABLE income_lots DISABLE TRIGGER source_immutable');
  await f.db.query("UPDATE income_lots SET remaining=CASE WHEN id=$1 THEN 0 ELSE remaining END,held=(id=$2),unlock_at=CASE WHEN id=$3 THEN clock_timestamp()+interval '1 day' ELSE unlock_at END",[lotId(1),lotId(2),lotId(3)]);
  await f.db.query('ALTER TABLE income_lots ENABLE TRIGGER source_immutable');
  const active=await f.order(1);await f.db.query('INSERT INTO wechat_income_holds(order_id,lot_id,user_id,amount) VALUES($1,$2,$3,1)',[active,lotId(4),f.user]);
  const roots=await f.transaction(db=>allocate(db,f.user,65,'withdrawal',randomUUID()));
  assert.deepEqual(roots.map(l=>l.id),Array.from({length:65},(_,i)=>lotId(i+5)));assert.ok(f.reads.every(r=>r.returned<=32));
  assert.equal((await f.db.query('SELECT remaining FROM income_lots WHERE id=$1',[lotId(4)])).rows[0].remaining,'1');
 }finally{f.close();}
});

test('purchase excludes its own active reservation, while another order reservation stays protected',async()=>{
 const f=await fixture();try{
  await f.seed(1);const own=await f.order(7),other=await f.order(2);
  await f.db.query('INSERT INTO wechat_income_holds(order_id,lot_id,user_id,amount) VALUES($1,$3,$4,7),($2,$3,$4,2)',[own,other,lotId(1),f.user]);
  await f.transaction(async db=>{
   const roots=await allocate(db,f.user,8,'purchase',own);assert.equal(roots[0].amount,8);
   // This is the same order-status change the payment caller performs before
   // deferred constraints run; otherwise consuming a committed hold must fail.
   await f.db.query("UPDATE orders SET status='WAITING_DELIVERY',paid_at=clock_timestamp() WHERE id=$1",[own]);
  });
  assert.equal((await f.db.query('SELECT remaining FROM income_lots')).rows[0].remaining,'2');
  const before=await f.totals();await assert.rejects(f.transaction(db=>allocate(db,f.user,1,'withdrawal',randomUUID())),{status:409});assert.deepEqual(await f.totals(),before);
 }finally{f.close();}
});

test('validation, maxLots and insufficient unlocked funds all fail before any mutation',async()=>{
 const f=await fixture();try{
  await f.seed(201,{amount:1});const before=await f.totals();
  await assert.rejects(f.transaction(db=>allocate(db,f.user,40,'withdrawal',randomUUID(),{validate:async roots=>{assert.equal(f.writes.length,0);assert.equal(roots.length,40);assert.equal(roots[0].source_kind,'sale-completed');assert.equal(roots.at(-1).amount,1);throw Error('review refused');}})),/review refused/);
  await assert.rejects(f.transaction(db=>allocate(db,f.user,201,'withdrawal',randomUUID(),{maxLots:200})),e=>{assert.equal(e.publicCode,'WITHDRAWAL_SOURCE_LIMIT');assert.equal(e.status,409);assert.equal(e.maxAmountMinor,200);return true;});
  assert.equal(f.writes.length,0);assert.deepEqual(await f.totals(),before);
  await f.db.query('ALTER TABLE income_lots DISABLE TRIGGER source_immutable');await f.db.query("UPDATE income_lots SET held=(id<>$1),unlock_at=CASE WHEN id=$1 THEN clock_timestamp()+interval '1 day' ELSE unlock_at END",[lotId(1)]);await f.db.query('ALTER TABLE income_lots ENABLE TRIGGER source_immutable');
  await assert.rejects(f.transaction(db=>allocate(db,f.user,1,'purchase',randomUUID())),{status:409});const order=await f.order(1);await assert.rejects(f.transaction(db=>reserveWechatIncome(db,f.user,order,1)),{status:409});assert.equal(f.writes.length,0);assert.deepEqual(await f.totals(),before);
 }finally{f.close();}
});

test('a real second-bulk trigger failure rolls back the earlier bulk and lot deductions',async()=>{
 const f=await fixture();try{
  await f.seed(40,{amount:1});const before=await f.totals();
  await f.db.query(`CREATE FUNCTION pg_temp.reject_second_allocation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.lot_id='${lotId(33)}'::uuid THEN RAISE EXCEPTION 'forced second bulk failure'; END IF;RETURN NEW;END $$`);
  await f.db.query('CREATE TRIGGER reject_second_allocation BEFORE INSERT ON fund_allocations FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_second_allocation()');
  await assert.rejects(f.transaction(db=>allocate(db,f.user,40,'purchase',randomUUID())),/forced second bulk failure/);
  assert.ok(f.writes.length>=3,'the first bulk and second deduction really executed before rollback');assert.deepEqual(await f.totals(),before);
 }finally{f.close();}
});

test('bulk reservations preserve deferred total/owner/maturity guards and roll back bad totals',async()=>{
 const f=await fixture();try{
  await f.seed(70,{amount:1,microseconds:true});const pending=await f.order(40);
  const roots=await f.transaction(db=>reserveWechatIncome(db,f.user,pending,40));assert.equal(roots.length,40);assert.equal(f.reads.length,2);assert.equal(f.writes.length,2);assert.ok(f.writes.every(w=>w.sql.startsWith('INSERT INTO wechat_income_holds')));assert.deepEqual(await f.totals(),{remaining:'70',allocations:'0',holds:'40'});
  const bad=await f.order(19),before=await f.totals();await assert.rejects(f.transaction(db=>reserveWechatIncome(db,f.user,bad,20)),/wechat income hold allocation mismatch/);assert.deepEqual(await f.totals(),before);
  // The actual production BEFORE trigger rejects a manually forged cooling hold.
  await f.db.query('ALTER TABLE income_lots DISABLE TRIGGER source_immutable');await f.db.query("UPDATE income_lots SET unlock_at=clock_timestamp()+interval '1 day' WHERE id=$1",[lotId(70)]);await f.db.query('ALTER TABLE income_lots ENABLE TRIGGER source_immutable');
  await assert.rejects(f.transaction(db=>db.query('INSERT INTO wechat_income_holds(order_id,lot_id,user_id,amount) VALUES($1,$2,$3,1)',[bad,lotId(70),f.user])),/income is cooling or frozen/);
 }finally{f.close();}
});
