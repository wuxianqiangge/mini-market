// Page lifecycle adapter. A hidden page must never respond to stale socket hints.
function watchRealtime(page,handler){
 if(page.stopRealtimeWatch)return;
 const app=typeof getApp==='function'?getApp():null;
 if(!app?.eventBus)return;
 const change=event=>handler(event),state=connected=>{if(!connected)handler({kind:'resync'});};
 app.eventBus.on('realtime-change',change);app.eventBus.on('realtime-state',state);
 page.stopRealtimeWatch=()=>{app.eventBus.off('realtime-change',change);app.eventBus.off('realtime-state',state);page.stopRealtimeWatch=null;};
}
module.exports={watchRealtime};
