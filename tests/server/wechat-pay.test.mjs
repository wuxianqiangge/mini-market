import mockIdentity from '../offline-identity.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createSign,createVerify,createCipheriv} from 'node:crypto';
import {createWechatPayClient,paymentConfigurationStatus,wechatCollectionEnabled} from '../../server/src/wechatPay.js';
const merchant=generateKeyPairSync('rsa',{modulusLength:2048}),platform=generateKeyPairSync('rsa',{modulusLength:2048});
const config={appId:mockIdentity.appId,merchantId:mockIdentity.merchant,certificateSerial:'AB'.repeat(16),publicKeyId:'PUB_KEY_ID_TEST_FIXTURE_ONLY',apiV3Key:'a'.repeat(32),privateKey:merchant.privateKey.export({format:'pem',type:'pkcs8'}),publicKey:platform.publicKey.export({format:'pem',type:'spki'})};
const time=1700000000000;
test('client pins an immutable configuration snapshot',async()=>{
 const input={...config},calls=[];const client=createWechatPayClient(input,{now:()=>time,fetcher:async(url)=>{calls.push(url);return {ok:true,headers:new Headers(signed('{}')),text:async()=>'{}'};}});
 input.appId=mockIdentity.otherApp;input.merchantId=mockIdentity.otherMerchant;assert.equal(client.identity.appId,config.appId);assert.equal(client.identity.merchantId,config.merchantId);assert.ok(Object.isFrozen(client.identity));assert.ok(Object.isFrozen(client));await client.queryOrder('order1');assert.ok(calls[0].endsWith('mchid='+config.merchantId));
});
function signed(raw,overrides={}){const timestamp=String(time/1000),nonce='notification-nonce';const signer=createSign('RSA-SHA256');signer.update(`${timestamp}\n${nonce}\n${raw}\n`);return {'wechatpay-timestamp':timestamp,'wechatpay-nonce':nonce,'wechatpay-serial':config.publicKeyId,'wechatpay-signature':signer.sign(platform.privateKey,'base64'),...overrides};}
test('empty configuration reports missing fields without opening collection',async()=>{const value=await paymentConfigurationStatus({WECHAT_APP_ID:config.appId});assert.equal(value.configured,false);assert.equal(value.enabled,false);assert.ok(value.missing.includes('WECHAT_PAY_API_V3_KEY'));assert.equal(JSON.stringify(value).includes(config.apiV3Key),false);});

test('chunked oversized payment response is stopped while outcome remains unknown',async()=>{
 let cancelled=false,n=0;const client=createWechatPayClient(config,{now:()=>time,fetcher:async()=>new Response(new ReadableStream({pull(c){if(n++<4)c.enqueue(new Uint8Array(300000));else c.close();},cancel(){cancelled=true;}}))});
 await assert.rejects(client.queryOrder('order1'),e=>e.status===503&&/未知|超限/.test(e.message));assert.equal(cancelled,true);
});

test('bounded streaming retains exact UTF-8 content for payment response verification',async()=>{
 const raw=JSON.stringify({description:'怪物😀',trade_state:'NOTPAY'}),bytes=new TextEncoder().encode(raw);let i=0;
 const client=createWechatPayClient(config,{now:()=>time,fetcher:async()=>new Response(new ReadableStream({pull(c){if(i<bytes.length)c.enqueue(bytes.slice(i,++i));else c.close();}}),{headers:signed(raw)})});
 assert.equal((await client.queryOrder('order1')).description,'怪物😀');
});
test('signed notifications reject modified content, wrong key identity and expired timestamps',()=>{const client=createWechatPayClient(config,{now:()=>time});const raw='{"amount":100}';assert.equal(client.verify(signed(raw),raw),true);assert.throws(()=>client.verify(signed(raw),'{}'));assert.throws(()=>client.verify(signed(raw,{'wechatpay-serial':'unknown'}),raw));assert.throws(()=>client.verify(signed(raw,{'wechatpay-timestamp':'1000000000'}),raw));});
test('notification must authenticate before AES-GCM decryption and reject a changed tag',()=>{const client=createWechatPayClient(config,{now:()=>time});const nonce='123456789012',associated='transaction';const cipher=createCipheriv('aes-256-gcm',Buffer.from(config.apiV3Key),Buffer.from(nonce));cipher.setAAD(Buffer.from(associated));const encrypted=Buffer.concat([cipher.update(JSON.stringify({mchid:config.merchantId,amount:{total:100}})),cipher.final(),cipher.getAuthTag()]);const envelope={id:'event1',event_type:'TRANSACTION.SUCCESS',resource:{algorithm:'AEAD_AES_256_GCM',nonce,associated_data:associated,ciphertext:encrypted.toString('base64')}};let raw=JSON.stringify(envelope);const decoded=client.decodeNotification(signed(raw),raw);assert.equal(decoded.data.amount.total,100);encrypted[encrypted.length-1]^=1;envelope.resource.ciphertext=encrypted.toString('base64');raw=JSON.stringify(envelope);assert.throws(()=>client.decodeNotification(signed(raw),raw),/解密失败/);});
test('mini-program parameters are signed with merchant private key',()=>{const client=createWechatPayClient(config,{now:()=>time,nonce:()=> 'fixed-nonce'});const p=client.paymentParameters('prepay_123');const verifier=createVerify('RSA-SHA256');verifier.update(`${config.appId}\n${p.timeStamp}\n${p.nonceStr}\n${p.package}\n`);assert.equal(verifier.verify(merchant.publicKey,p.paySign,'base64'),true);assert.equal(p.signType,'RSA');});
test('query requests sign canonical URL and verify the exact response bytes',async()=>{let captured;const raw=JSON.stringify({trade_state:'NOTPAY'});const headers=signed(raw);const client=createWechatPayClient(config,{now:()=>time,nonce:()=> 'fixed-nonce',fetcher:async(url,options)=>{captured={url,options};return {ok:true,headers:new Headers(headers),text:async()=>raw};}});assert.equal((await client.queryOrder('order123')).trade_state,'NOTPAY');assert.ok(captured.url.startsWith('https://api.mch.weixin.qq.com/v3/'));assert.equal(captured.options.redirect,'error');const signature=captured.options.headers.Authorization.match(/signature="([^"]+)"/)[1];const verifier=createVerify('RSA-SHA256');verifier.update(`GET\n/v3/pay/transactions/out-trade-no/order123?mchid=${config.merchantId}\n${time/1000}\nfixed-nonce\n\n`);assert.equal(verifier.verify(merchant.publicKey,signature,'base64'),true);assert.throws(()=>client.queryOrder('../other'));});
test('unsigned successful responses and network ambiguity never count as successful payment',async()=>{const client=createWechatPayClient(config,{now:()=>time,fetcher:async()=>({ok:true,headers:new Headers(),text:async()=>'{"trade_state":"SUCCESS"}'})});await assert.rejects(client.queryOrder('order1'),/签名信息无效/);const offline=createWechatPayClient(config,{fetcher:async()=>{throw new Error('timeout');}});await assert.rejects(offline.closeOrder('order1'),/状态未知/);});

test('collection requires both product confirmation and explicit payment switch',()=>{
 assert.equal(wechatCollectionEnabled({}),false);assert.equal(wechatCollectionEnabled({WECHAT_PAY_ENABLED:'true'}),false);assert.equal(wechatCollectionEnabled({WECHAT_PAY_PRODUCT_CONFIRMED:'true'}),false);assert.equal(wechatCollectionEnabled({WECHAT_PAY_ENABLED:'true',WECHAT_PAY_PRODUCT_CONFIRMED:'true'}),true);
});
test('test payment is limited to explicit server-side account IDs',()=>{
 const user=mockIdentity.sampleId(3),env={WECHAT_PAY_PRODUCT_CONFIRMED:'true',WECHAT_PAY_ENABLED:'false',WECHAT_PAY_TEST_ENABLED:'true',WECHAT_PAY_TEST_USER_IDS:user};assert.equal(wechatCollectionEnabled(env),false);assert.equal(wechatCollectionEnabled(env,user),true);assert.equal(wechatCollectionEnabled(env,'other'),false);assert.equal(wechatCollectionEnabled({...env,WECHAT_PAY_PRODUCT_CONFIRMED:'false'},user),false);
});

test('prepay and refund use fixed full-order amounts and HTTPS callbacks',async()=>{
 const calls=[];const raw='{}';const client=createWechatPayClient({...config,publicBaseUrl:'https://market.example.invalid'},{now:()=>time,fetcher:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return {ok:true,headers:new Headers(signed(raw)),text:async()=>raw};}});
 await client.prepay({outTradeNo:'order1',openid:'buyer1',amount:123,expiresAt:time+900000});await client.refund({outTradeNo:'order1',outRefundNo:'refund1',amount:123});
 assert.equal(calls[0].body.payer.openid,'buyer1');assert.equal(calls[0].body.amount.total,123);assert.equal(calls[0].body.notify_url,'https://market.example.invalid/api/payments/wechat/payment-notify');assert.deepEqual(calls[1].body.amount,{refund:123,total:123,currency:'CNY'});assert.equal(calls[1].body.out_refund_no,'refund1');
 assert.throws(()=>client.prepay({outTradeNo:'order1',openid:'buyer',amount:1.5,expiresAt:time}));
});
