import {readResponseText,discardResponseBody} from './httpBody.js';
// One instance belongs to one WeChat application. Never share token caches across AppIDs.
export function createWechatApi({ appid, secret, fetcher = fetch }) {
  let cachedToken = '';
  let expiresAt = 0;
  let tokenRequest;
  const invalidTokens = new Set([40001, 40014, 42001]);
  function unavailable() {
    const error = new Error('微信服务暂不可用，请重新授权后重试');
    error.status = 502;
    return error;
  }
  async function post(path, data, token) {
    const url = new URL(path, 'https://api.weixin.qq.com');
    if (url.origin !== 'https://api.weixin.qq.com' || !path.startsWith('/')) throw unavailable();
    if (token) url.searchParams.set('access_token', token);
    try {
      const response = await fetcher(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data), signal: AbortSignal.timeout(8000), redirect: 'error',
      });
      if (!response.ok) {await discardResponseBody(response);throw unavailable();}
      const raw=await readResponseText(response,131072);
      const result = JSON.parse(raw);
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw unavailable();
      return result;
    } catch { throw unavailable(); }
  }
  async function token() {
    if (cachedToken && Date.now() < expiresAt) return cachedToken;
    if (!appid || !secret) throw unavailable();
    if (!tokenRequest) {
      tokenRequest = (async () => {
        const data = await post('/cgi-bin/stable_token', {
          grant_type: 'client_credential', appid, secret, force_refresh: false,
        });
        if (data.errcode || typeof data.access_token !== 'string' || !data.access_token ||
            !Number.isFinite(data.expires_in) || data.expires_in <= 60) throw unavailable();
        cachedToken = data.access_token;
        expiresAt = Date.now() + (data.expires_in - 60) * 1000;
        return cachedToken;
      })().finally(() => { tokenRequest = undefined; });
    }
    return tokenRequest;
  }
  return {
    async request(path, data) {
      let usedToken = await token();
      let result = await post(path, data, usedToken);
      if (invalidTokens.has(Number(result.errcode))) {
        if (cachedToken === usedToken) { cachedToken = ''; expiresAt = 0; }
        usedToken = await token();
        result = await post(path, data, usedToken);
      }
      // Do not return provider messages: they can include credentials or submitted data.
      if (result.errcode && Number(result.errcode) !== 0) {
        const error=unavailable();const code=Number(result.errcode);
        if(Number.isSafeInteger(code))error.wechatCode=code;throw error;
      }
      return result;
    },
  };
}

let shared,sharedApp,sharedSecret;
export function sharedWechatApi(){
 if(!shared || sharedApp!==process.env.WECHAT_APP_ID || sharedSecret!==process.env.WECHAT_APP_SECRET){
  sharedApp=process.env.WECHAT_APP_ID;sharedSecret=process.env.WECHAT_APP_SECRET;
  shared=createWechatApi({appid:sharedApp,secret:sharedSecret});
 }return shared;
}
