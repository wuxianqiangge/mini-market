// Coordinates complete accounting reports only. Transaction-time wallet guards never use this cache.
export function summarizeAccounting(state,now=Date.now()){
 const checkedAt=state.checkedAt || null,age=checkedAt?now-new Date(checkedAt).getTime():Infinity;
 const stale=!Number.isFinite(age) || age<0 || age>93600000;
 const unavailable=!state.report || !!state.failed || !!state.incomplete && !state.running;
 const internalBad=state.report&&(state.report.internalOk===false || Number(state.report.accountIssueCount)>0||Number(state.report.businessIssueCount)>0||Number(state.report.withdrawalIssueCount)>0||Number(state.report.orderIssueCount)>0||state.report.platform?.ok===false);
 return {hasIssues:!!internalBad,sourceReviewRequired:!!state.report&&(state.report.sourceReviewRequired===true||state.report.platform?.cashBacked===false),ok:!!state.report?.ok && !unavailable && !stale && !state.running,running:!!state.running,unavailable,stale,checkedAt};
}
export function createAccountingChecks({read,claim,compute,now=Date.now,wait=ms=>new Promise(r=>setTimeout(r,ms))}){
 let active;
 const status=async()=>summarizeAccounting(await read(),now());
 const fresh=state=>state.report && !state.failed && !state.incomplete && now()-new Date(state.checkedAt).getTime()>=0 && now()-new Date(state.checkedAt).getTime()<300000;
 async function start({force=false}={}){
  let state=await read();if(state.running || !force && fresh(state))return summarizeAccounting(state,now());
  const lease=await claim();if(!lease)return status();
  try{state=await read();if(!force && fresh(state)){await lease.release();return status();}await lease.begin();}
  catch(error){await lease.release();throw error;}
  const work=(async()=>{try{await lease.save(await compute(lease));}catch{try{await lease.fail();}catch{}console.error('Accounting report collection failed');}finally{await lease.release();}})();
  active=work;work.catch(()=>{console.error('Accounting report lock release failed');}).finally(()=>{if(active===work)active=null;});
  return status();
 }
 async function report({force=true}={}){
  await start({force});const deadline=Date.now()+30000;let state=await read();
  while(state.running){if(Date.now()>=deadline)throw Error('对账仍在进行，请稍后查看结果');await wait(250);state=await read();}
  if(!state.report || state.failed || state.incomplete)throw Error('对账未完成，请稍后重新核查');
  return state.report;
 }
 return {start,status,report,cached:async()=>{const state=await read();const view=summarizeAccounting(state,now());return {...(state.report||{}),...view};},settled:()=>active || Promise.resolve()};
}
export function databaseAccountingChecks({pool,compute}){
 const lockKey=1937003101;
 const read=async()=>{const {rows}=await pool.query(`SELECT s.report,s.checked_at "checkedAt",s.failed,
  (s.started_at IS NOT NULL AND (s.finished_at IS NULL OR s.started_at>s.finished_at)) incomplete,
  EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=0 AND objid=$1::oid AND objsubid=1 AND granted) running
  FROM (SELECT 1) base LEFT JOIN accounting_check_state s ON s.id=true`,[lockKey]);return rows[0];};
 const claim=async()=>{
  const client=await pool.connect();let locked=false,connectionError;const onError=error=>{connectionError=error;};client.on('error',onError);
  const release=error=>{client.removeListener('error',onError);client.release(error);};
  try{locked=(await client.query('SELECT pg_try_advisory_lock($1::bigint) locked',[lockKey])).rows[0].locked;if(!locked){release();return null;}}
  catch(error){release(error);throw error;}
  let released=false;
  return {
   run:async action=>{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');try{await client.query("SET LOCAL lock_timeout='5s'");await client.query("SET LOCAL statement_timeout='10s'");const report=await action(client);await client.query('COMMIT');return report;}catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}},
   begin:()=>client.query('INSERT INTO accounting_check_state(id,started_at) VALUES(true,clock_timestamp()) ON CONFLICT(id) DO UPDATE SET started_at=clock_timestamp()'),
   save:report=>client.query('UPDATE accounting_check_state SET report=$1,checked_at=clock_timestamp(),finished_at=clock_timestamp(),failed=false WHERE id=true',[report]),
   fail:()=>client.query('UPDATE accounting_check_state SET finished_at=clock_timestamp(),failed=true WHERE id=true'),
   release:async()=>{if(released)return;released=true;if(connectionError){release(connectionError);return;}try{await client.query('SELECT pg_advisory_unlock($1::bigint)',[lockKey]);release();}catch(error){release(error);throw error;}},
  };
 };
 return createAccountingChecks({read,claim,compute:lease=>lease.run(compute)});
}
