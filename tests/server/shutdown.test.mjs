import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
const flush=()=>new Promise(r=>setImmediate(r));
test('shutdown stops new HTTP traffic, drains handlers and workers before ending the pool, once',async()=>{
 const source=fs.readFileSync('server/src/server.js','utf8');const at=source.includes('let stopping')?source.indexOf('let stopping'):source.lastIndexOf("for (const signal of");
 const events=[],handlers={},callbacks=[];let ended=0;
 const service=name=>({close(cb){events.push(name);callbacks.push(cb);},closeAllConnections(){}});
 vm.runInNewContext(source.slice(at),{Promise,console,setTimeout:()=>({unref(){}}),clearTimeout(){},process:{on:(s,f)=>{handlers[s]=f;},exit:code=>events.push('exit:'+code)},api:service('api-close'),admin:service('admin-close'),pool:{async end(){ended++;events.push('pool-end');}},realtime:{async stop(){events.push('realtime-stop');}},buyerWorker:{async stop(){events.push('buyer-stop');}},payoutWorker:{async stop(){events.push('payout-stop');}}});
 handlers.SIGTERM();await flush();assert.equal(ended,0,'active request handlers still require their database pool');assert.ok(events.indexOf('api-close')<events.indexOf('buyer-stop'),'stop accepting before waiting for workers');
 handlers.SIGINT();assert.equal(callbacks.length,2,'repeated signals cannot start another shutdown');for(const close of callbacks)close();await flush();assert.equal(ended,1);assert.equal(events.at(-1),'exit:0');
});
test('idle database connection errors are handled without logging credentials',()=>{
 const messages=[];class Pool extends EventEmitter{};const pg={Pool};
 const source=fs.readFileSync('server/src/db.js','utf8').replace("import pg from 'pg';",'').replaceAll('export ','');
 vm.runInNewContext(source+';globalThis.instance=pool;',{pg,process:{env:{}},console:{error:(...args)=>messages.push(args)},globalThis:pg});
 assert.doesNotThrow(()=>pg.instance.emit('error',Object.assign(Error('secret-value'),{code:'ECONNRESET'})));assert.equal(messages.length,1);assert.ok(!JSON.stringify(messages).includes('secret-value'));
});
