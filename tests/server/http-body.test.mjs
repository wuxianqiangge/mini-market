import test from 'node:test';
import assert from 'node:assert/strict';
import {readResponseText,discardResponseBody} from '../../server/src/httpBody.js';
test('response byte cap applies to chunked payloads and cancels before buffering the whole body',async()=>{
 let cancelled=false,pulls=0;const response=new Response(new ReadableStream({pull(c){pulls++;if(pulls<=5)c.enqueue(new Uint8Array(40));else c.close();},cancel(){cancelled=true;}}));
 await assert.rejects(readResponseText(response,64),/limit/);assert.equal(cancelled,true);assert.ok(pulls<5);
});
test('declared oversized response is cancelled without reading text',async()=>{
 let cancelled=0,read=0;await assert.rejects(readResponseText({headers:new Headers({'content-length':'1000'}),body:{cancel:async()=>cancelled++},text:async()=>{read++;return ''; }},64),/limit/);assert.equal(cancelled,1);assert.equal(read,0);
});
test('bounded reader preserves split UTF-8 and empty bodies',async()=>{
 const bytes=new TextEncoder().encode('中文😀');let i=0;
 const stream=new ReadableStream({pull(c){if(i<bytes.length)c.enqueue(bytes.slice(i,++i));else c.close();}});
 assert.equal(await readResponseText(new Response(stream),100),'中文😀');assert.equal(await readResponseText(new Response(null),10),'');
});
test('reader errors cancel and release the reader without exposing contents',async()=>{
 let cancelled=false,released=false;const response={headers:new Headers(),body:{getReader:()=>({read:async()=>{throw Error('broken');},cancel:async()=>{cancelled=true;},releaseLock:()=>{released=true;}})}};
 await assert.rejects(readResponseText(response,64),/broken/);assert.equal(cancelled,true);assert.equal(released,true);
 await assert.doesNotReject(discardResponseBody({body:{cancel:async()=>{throw Error('already closed');}}}));
});
