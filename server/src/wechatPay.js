import {readFile} from 'node:fs/promises';
import {readResponseText} from './httpBody.js';
import {createPrivateKey,createPublicKey,createSign,createVerify,createDecipheriv,randomBytes} from 'node:crypto';

const fields=['WECHAT_PAY_MCH_ID','WECHAT_PAY_API_V3_KEY','WECHAT_PAY_CERT_SERIAL','WECHAT_PAY_PRIVATE_KEY','WECHAT_PAY_PUBLIC_KEY_ID','WECHAT_PAY_PUBLIC_KEY'];
const invalid=message=>{throw Object.assign(new Error(message),{status:503});};
const id=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,32}$/.test(value);
export async function paymentConfigurationStatus(env=process.env){
 const missing=fields.filter(name=>!env[name]);const files={};
 for(const name of ['WECHAT_PAY_PRIVATE_KEY','WECHAT_PAY_PUBLIC_KEY']){files[name]=false;if(env[name])try{const value=await readFile(env[name]);const key=name.endsWith('PRIVATE_KEY')?createPrivateKey(value):createPublicKey(value);files[name]=key.asymmetricKeyType==='rsa' && key.asymmetricKeyDetails?.modulusLength>=2048;}catch{}}
 const configured=missing.length===0 && Object.values(files).every(Boolean) && /^[A-Za-z0-9]{32}$/.test(env.WECHAT_PAY_API_V3_KEY || '') && /^\d{8,16}$/.test(env.WECHAT_PAY_MCH_ID || '') && /^[A-Fa-f0-9]{16,64}$/.test(env.WECHAT_PAY_CERT_SERIAL || '') && /^PUB_KEY_ID_[A-Za-z0-9_]{10,128}$/.test(env.WECHAT_PAY_PUBLIC_KEY_ID || '');
 return {configured,enabled:configured && wechatCollectionEnabled(env),testMode:env.WECHAT_PAY_TEST_ENABLED==='true',testAccountCount:wechatTestAccounts(env).length,productConfirmed:env.WECHAT_PAY_PRODUCT_CONFIRMED==='true',appId:env.WECHAT_APP_ID || '',merchantConfigured:Boolean(env.WECHAT_PAY_MCH_ID),apiV3KeyConfigured:Boolean(env.WECHAT_PAY_API_V3_KEY),merchantCertificateSerialConfigured:Boolean(env.WECHAT_PAY_CERT_SERIAL),wechatPublicKeyIdConfigured:Boolean(env.WECHAT_PAY_PUBLIC_KEY_ID),privateKeyReadable:files.WECHAT_PAY_PRIVATE_KEY,publicKeyReadable:files.WECHAT_PAY_PUBLIC_KEY,missing,
   message:configured?'凭据已配置，支持订单全额微信付款及原路退款；产品权限、业务适用性和真实付款退款仍需验收。':'缺少或无法读取支付凭据。绑定AppID不等于支付接口已接通。'};
}

// Only verified channel results may enter the order/accounting state machine.
export function createWechatPayClient(config,{fetcher=fetch,now=()=>Date.now(),nonce=()=>randomBytes(16).toString('hex')}={}){
 config=Object.freeze({...config});
 if(!/^wx[A-Za-z0-9]{16}$/.test(config.appId) || !/^\d{8,16}$/.test(config.merchantId) || !/^[A-Fa-f0-9]{16,64}$/.test(config.certificateSerial) || !/^PUB_KEY_ID_[A-Za-z0-9_]{10,128}$/.test(config.publicKeyId) || !/^[A-Za-z0-9]{32}$/.test(config.apiV3Key))invalid('微信支付配置格式无效');
 const privateKey=createPrivateKey(config.privateKey),publicKey=createPublicKey(config.publicKey);
 if([privateKey,publicKey].some(key=>key.asymmetricKeyType!=='rsa' || key.asymmetricKeyDetails?.modulusLength<2048))invalid('微信支付需要RSA 2048位或以上密钥');
 const sign=text=>{const signer=createSign('RSA-SHA256');signer.update(text);return signer.sign(privateKey,'base64');};
 function verify(headers,body){
  const get=name=>typeof headers.get==='function'?headers.get(name):headers[name.toLowerCase()];
  const timestamp=get('Wechatpay-Timestamp'),serial=get('Wechatpay-Serial'),token=get('Wechatpay-Nonce'),signature=get('Wechatpay-Signature');
  if(typeof body!=='string' || Buffer.byteLength(body)>524288 || serial!==config.publicKeyId || typeof timestamp!=='string' || !/^\d{10,12}$/.test(timestamp) || Math.abs(now()/1000-Number(timestamp))>300 || typeof token!=='string' || token.length<1 || token.length>256 || typeof signature!=='string' || signature.length>2048 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature))invalid('微信支付签名信息无效或已过期');
  const verifier=createVerify('RSA-SHA256');verifier.update(`${timestamp}\n${token}\n${body}\n`);
  if(!verifier.verify(publicKey,signature,'base64'))invalid('微信支付签名校验失败');
  return true;
 }
 async function request(method,path,data){
  if(!['GET','POST'].includes(method) || !path.startsWith('/v3/') || /[\r\n#]/.test(path))invalid('支付接口路径无效');
  const body=data===undefined?'':JSON.stringify(data),timestamp=String(Math.floor(now()/1000)),token=nonce();
  const signature=sign(`${method}\n${path}\n${timestamp}\n${token}\n${body}\n`);
  const authorization=`WECHATPAY2-SHA256-RSA2048 mchid="${config.merchantId}",nonce_str="${token}",timestamp="${timestamp}",serial_no="${config.certificateSerial}",signature="${signature}"`;
  let response;
  try{response=await fetcher('https://api.mch.weixin.qq.com'+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json','Wechatpay-Serial':config.publicKeyId},...(body?{body}:{})});}catch{invalid('微信支付网络状态未知，请先查单，不能据此重复收款或退款');}
  let raw;try{raw=await readResponseText(response,524288);}catch{invalid('微信支付响应读取失败或超限，结果未知，请先查单');}verify(response.headers,raw);
  const result=raw?JSON.parse(raw):{};
  if(!response.ok){const channelCode=typeof result.code==='string' && /^[A-Z0-9_]{1,80}$/.test(result.code)?result.code:'UNKNOWN';throw Object.assign(new Error('微信支付接口未成功（'+channelCode+'），请联系管理员核查'),{status:503,channelCode});}
  return result;
 }
 function decrypt(resource){
  if(!resource || resource.algorithm!=='AEAD_AES_256_GCM' || typeof resource.nonce!=='string' || Buffer.byteLength(resource.nonce)!==12 || typeof resource.ciphertext!=='string' || resource.ciphertext.length>524288 || (resource.associated_data!==undefined && typeof resource.associated_data!=='string'))invalid('微信支付通知密文格式无效');
  try{const data=Buffer.from(resource.ciphertext,'base64');if(data.length<=16)throw new Error();const decipher=createDecipheriv('aes-256-gcm',Buffer.from(config.apiV3Key),Buffer.from(resource.nonce));decipher.setAuthTag(data.subarray(-16));decipher.setAAD(Buffer.from(resource.associated_data || ''));return JSON.parse(Buffer.concat([decipher.update(data.subarray(0,-16)),decipher.final()]).toString('utf8'));}catch{invalid('微信支付通知解密失败');}
 }
 return Object.freeze({
  identity:Object.freeze({appId:config.appId,merchantId:config.merchantId}),
  signedRequest:request,
  verify,
  decodeNotification(headers,raw){verify(headers,raw);const envelope=JSON.parse(raw);return {id:envelope.id,eventType:envelope.event_type,data:decrypt(envelope.resource)};},
  paymentParameters(prepayId){if(typeof prepayId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(prepayId))invalid('微信预支付标识无效');const timeStamp=String(Math.floor(now()/1000)),nonceStr=nonce(),packageValue='prepay_id='+prepayId;return {timeStamp,nonceStr,package:packageValue,signType:'RSA',paySign:sign(`${config.appId}\n${timeStamp}\n${nonceStr}\n${packageValue}\n`)};},
  queryOrder(outTradeNo){if(!id(outTradeNo))invalid('支付单号无效');return request('GET',`/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${config.merchantId}`);},
  closeOrder(outTradeNo){if(!id(outTradeNo))invalid('支付单号无效');return request('POST',`/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}/close`,{mchid:config.merchantId});},
  prepay({outTradeNo,openid,amount,expiresAt}){if(!id(outTradeNo) || typeof openid!=='string' || openid.length<1 || openid.length>128 || !Number.isSafeInteger(amount) || amount<1 || amount>100000000)invalid('微信下单参数无效');return request('POST','/v3/pay/transactions/jsapi',{appid:config.appId,mchid:config.merchantId,description:'开源集市订单',out_trade_no:outTradeNo,...(expiresAt==null?{}:{time_expire:new Date(expiresAt).toISOString()}),notify_url:callbackUrl('payment'),amount:{total:amount,currency:'CNY'},payer:{openid}});},
  refund({outTradeNo,outRefundNo,amount}){if(!id(outTradeNo) || !id(outRefundNo) || !Number.isSafeInteger(amount) || amount<1 || amount>100000000)invalid('微信退款参数无效');return request('POST','/v3/refund/domestic/refunds',{out_trade_no:outTradeNo,out_refund_no:outRefundNo,reason:'订单售后原路退款',notify_url:callbackUrl('refund'),amount:{refund:amount,total:amount,currency:'CNY'}});},
  queryRefund(outRefundNo){if(!id(outRefundNo))invalid('退款单号无效');return request('GET',`/v3/refund/domestic/refunds/${encodeURIComponent(outRefundNo)}`);},
 });
 function callbackUrl(type){if(!/^https:\/\/[a-zA-Z0-9.-]+$/.test(config.publicBaseUrl || ''))invalid('支付通知域名无效');return config.publicBaseUrl+'/api/payments/wechat/'+type+'-notify';}
}

let clientPromise;
function wechatTestAccounts(env){return String(env.WECHAT_PAY_TEST_USER_IDS || '').split(',').map(s=>s.trim()).filter(s=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s));}
export function wechatCollectionEnabled(env=process.env,userId=''){return env.WECHAT_PAY_PRODUCT_CONFIRMED==='true' && (env.WECHAT_PAY_ENABLED==='true' || env.WECHAT_PAY_TEST_ENABLED==='true' && wechatTestAccounts(env).includes(userId));}
export async function configuredWechatClient(){
 if(!clientPromise)clientPromise=(async()=>{const env=process.env;return createWechatPayClient({appId:env.WECHAT_APP_ID,merchantId:env.WECHAT_PAY_MCH_ID,certificateSerial:env.WECHAT_PAY_CERT_SERIAL,publicKeyId:env.WECHAT_PAY_PUBLIC_KEY_ID,apiV3Key:env.WECHAT_PAY_API_V3_KEY,publicBaseUrl:env.PUBLIC_BASE_URL,privateKey:await readFile(env.WECHAT_PAY_PRIVATE_KEY),publicKey:await readFile(env.WECHAT_PAY_PUBLIC_KEY)});})().catch(error=>{clientPromise=null;throw error;});
 return clientPromise;
}
