import test,{after} from 'node:test';import assert from 'node:assert/strict';import {pool} from '../../server/src/db.js';import {databaseAccountingChecks} from '../../server/src/accountingChecks.js';
if(new URL(process.env.DATABASE_URL || 'postgresql:///invalid').pathname!=='/mini_market_integration_test')throw Error('Requires isolated test database');
after(()=>pool.end());
test('independent database coordinators serialize full checks, reuse results and expose failures',async()=>{
 await pool.query('DELETE FROM accounting_check_state');let runs=0,resolve;const compute=()=>{runs++;return new Promise(r=>{resolve=r;});};const a=databaseAccountingChecks({pool,compute}),b=databaseAccountingChecks({pool,compute});
 try{
  const s=await a.start({force:true});assert.equal(s.running,true);await Promise.all(Array.from({length:10},(_,i)=>(i%2?a:b).start()));assert.equal(runs,1);
  const lock=(await pool.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=0 AND objid=1937003101::oid AND objsubid=1 AND granted")).rows[0];assert.equal(lock.n,1);
  const joining=b.report();resolve({ok:true,marker:'isolated-coordination'});assert.equal((await joining).marker,'isolated-coordination');await a.settled();await b.start();assert.equal(runs,1);assert.equal((await b.status()).ok,true);
  const bad=databaseAccountingChecks({pool,compute:async()=>{throw Error('isolated failure')}});await bad.start({force:true});await bad.settled();const failure=await a.status();assert.equal(failure.ok,false);assert.equal(failure.unavailable,true);
  await pool.query("UPDATE accounting_check_state SET failed=false,started_at=clock_timestamp(),finished_at=clock_timestamp()-interval '1 minute'");const interrupted=await a.status();assert.equal(interrupted.ok,false);assert.equal(interrupted.unavailable,true);assert.equal(interrupted.running,false);assert.equal((await pool.query('SELECT count(*)::int n FROM accounting_check_state')).rows[0].n,1);
 }finally{if(resolve)resolve({ok:true});await a.settled();await b.settled();await pool.query('DELETE FROM accounting_check_state');}
});

test('terminating the isolated lock backend also terminates its report transaction',async()=>{
 let started;const computing=new Promise(r=>{started=r;});const doomed=databaseAccountingChecks({pool,compute:async db=>{const pid=(await db.query('SELECT pg_backend_pid() pid')).rows[0].pid;started(pid);await db.query('SELECT pg_sleep(30)');return {ok:true};}});
 try{await doomed.start({force:true});const pid=await computing;const stopped=await pool.query('SELECT pg_terminate_backend(pid) stopped FROM pg_stat_activity WHERE pid=$1 AND datname=current_database() AND pid<>pg_backend_pid()',[pid]);assert.equal(stopped.rows[0].stopped,true);await doomed.settled();const state=await doomed.status();assert.equal(state.running,false);assert.equal(state.ok,false);assert.equal(state.unavailable,true);assert.equal((await pool.query('SELECT count(*)::int n FROM pg_stat_activity WHERE pid=$1',[pid])).rows[0].n,0);
 const recovery=databaseAccountingChecks({pool,compute:async db=>{assert.equal((await db.query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on');return {ok:true,marker:'recovered'};}});assert.equal((await recovery.report()).marker,'recovered');
 }finally{await doomed.settled();await pool.query('DELETE FROM accounting_check_state');}
});
