// A soft deadline stops new work; an already-started transaction completes normally.
export async function runImageMaintenance({backfill,cleanup,now=()=>performance.now(),maxImages=100,budgetMs=8000}){
 if(!Number.isInteger(maxImages)||maxImages<1||maxImages>100 || !Number.isFinite(budgetMs)||budgetMs<1||budgetMs>30000)throw Error('Invalid image maintenance budget');
 const start=now(),shouldContinue=()=>now()-start<budgetMs;
 const totals={examined:0,queued:0,protected:0,stageFailed:0,completed:0,retryPending:0,errors:[]};
 let attempts=0,stopReason='caught-up',caughtUp=false;
 async function batch(){
  const v=await cleanup({limit:Math.min(10,maxImages-totals.examined),jobLimit:10,shouldContinue});attempts++;
  for(const k of ['examined','queued','protected','stageFailed','completed','retryPending'])totals[k]+=v[k] || 0;
  totals.errors.push(...(v.errors || []));
  caughtUp=!v.examined && !v.completed && !v.retryPending;
 }
 // Start one cleanup/retry batch before optional legacy encoding so it cannot
 // repeatedly consume every maintenance window ahead of queued deletion work.
 if(shouldContinue())await batch();
 const filled=shouldContinue()?await backfill({limit:10,shouldContinue}):{processed:0,updated:0,failed:0,errors:[],skipped:'time-budget'};
 while(!caughtUp && shouldContinue() && totals.examined<maxImages && attempts<10)await batch();
 if(!shouldContinue())stopReason='time-budget';else if(totals.examined>=maxImages || attempts>=10)stopReason='item-limit';
 return {backfill:filled,cleanup:totals,stopReason,elapsedMillis:Math.ceil(now()-start),failed:!!(filled.failed || totals.stageFailed || totals.retryPending)};
}
