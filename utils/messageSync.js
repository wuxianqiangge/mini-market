// IDs remain strings: BIGINT message sequences can exceed JS integer precision.
function compareIds(a, b) {
  const left = String(a); const right = String(b);
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
}
function mergeMessages(current, incoming) {
  const map = new Map(current.map(item => [String(item.id), item]));
  incoming.forEach(item => map.set(String(item.id), item));
  return [...map.values()].sort((a, b) => compareIds(a.id, b.id));
}
// Recursive timers schedule only after completion. A generation suppresses
// responses from a request started before onHide/onUnload.
function createPoller(fetch, apply, interval, timers = { setTimeout, clearTimeout }, onError = () => {}) {
  let active = false; let busy = false; let generation = 0; let timer; let pending=false,failures=0;
  async function tick() {
    if (!active || busy) return;
    const started = generation; busy = true;
    try { const result = await fetch(); if (active && generation === started){await apply(result);failures=0;} }
    catch (error) { if (active && generation === started){failures++;onError(error);} }
    finally {
      busy = false;
      if (active) { const base=typeof interval==='function'?interval():interval;const delay=generation!==started?0:failures?Math.min(120000,base*2**Math.min(failures,6)):pending?0:base;pending=false;timer=timers.setTimeout(()=>{timer=null;tick();},delay); }
    }
  }
  return {
    start() { if (active) return; active = true; failures=0;generation++; tick(); },
    stop() { active = false; pending=false; generation++; timers.clearTimeout(timer);timer=null; },
    wake() { if(!active || failures&&timer!=null)return;timers.clearTimeout(timer);timer=null;if(busy){pending=true;return;}tick(); },
  };
}
module.exports = { compareIds, mergeMessages, createPoller };
