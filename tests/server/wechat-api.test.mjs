import test from 'node:test';
import assert from 'node:assert/strict';
import {createWechatApi} from '../../server/src/wechatApi.js';

test('WeChat access tokens are cached per app and refreshed once on token rejection',async()=>{
  const calls=[];let tokens=0,reject=true;
  const client=createWechatApi({appid:'test-app',secret:'never-display',fetcher:async(url,options)=>{
    calls.push({url:String(url),body:JSON.parse(options.body)});
    if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'token-'+(++tokens),expires_in:7200});
    if(reject){reject=false;return Response.json({errcode:40014,errmsg:'sensitive provider details'});}
    return Response.json({phone_info:{ok:true}});
  }});
  assert.deepEqual(await client.request('/wxa/business/getuserphonenumber',{code:'one'}),{phone_info:{ok:true}});
  await client.request('/wxa/business/getuserphonenumber',{code:'two'});
  assert.equal(tokens,2);assert.equal(calls.length,5);
  assert.equal(calls[0].body.force_refresh,false);
});
test('WeChat API errors never reveal provider messages or credentials',async()=>{
  const client=createWechatApi({appid:'test-app',secret:'private',fetcher:async()=>Response.json({errcode:40013,errmsg:'private secret code'})});
  await assert.rejects(()=>client.request('/wxa/business/getuserphonenumber',{code:'private'}),e=>e.status===502 && !/private/.test(e.message));
});
test('WeChat API refuses arbitrary external endpoints',async()=>{
  let calls=0;
  const client=createWechatApi({appid:'test-app',secret:'private',fetcher:async()=>{calls++;return Response.json({access_token:'t',expires_in:7200});}});
  await assert.rejects(()=>client.request('//example.test/leak',{}));
  assert.equal(calls,1); // Only the fixed WeChat token endpoint was requested.
});

test('WeChat rejected HTTP responses release their connection body',async()=>{
 let cancelled=false;const client=createWechatApi({appid:'test',secret:'private',fetcher:async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),{status:503})});
 await assert.rejects(client.request('/wxa/business/getuserphonenumber',{}),e=>e.status===502);assert.equal(cancelled,true);
});
