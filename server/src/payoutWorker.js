export function createPayoutWorker({claim,prepare,provider,applyResult,recordError,schedule=setTimeout,cancel=clearTimeout}){
 let stopped=true,busy=false,timer=null,idle=5000,wakeAgain=false;
 async function runBatch(){if(busy)return;busy=true;let count=0;try{for(;count<10;count++){
  const task=await claim();if(!task)break;
  let operation='query';try{const a=await prepare(task);if(!a)continue;
   const sending=task.status==='queued'||a.resendOriginal;operation=sending?'send':'query';const client=await provider();
   const r=sending?await client.transfer(a):await client.queryTransfer(task.out_bill_no);await applyResult(task.id,r,{source:operation});
  }catch(e){await recordError({...task,operation},e);}
 }}finally{busy=false;}return count;}
 async function tick(){timer=null;if(stopped)return;try{idle=await runBatch()?5000:Math.min(idle*2,60000);}catch{idle=60000;console.error('Payout worker needs inspection');}if(!stopped){const delay=wakeAgain?100:idle;wakeAgain=false;timer=schedule(tick,delay);timer?.unref?.();}}
 return {runBatch,start(){if(!stopped)return;stopped=false;timer=schedule(tick,100);timer?.unref?.();},kick(){if(stopped)return;if(busy){wakeAgain=true;return;}if(timer)cancel(timer);timer=schedule(tick,100);timer?.unref?.();},async stop(){stopped=true;if(timer)cancel(timer);while(busy)await new Promise(r=>setTimeout(r,20));}};
}
