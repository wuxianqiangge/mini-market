import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pool, transaction } from './db.js';
import {readResponseText,discardResponseBody} from './httpBody.js';
import {validateLegalAcceptance,recordLegal,currentLegal} from './legal.js';
export function fail(message, status = 400) { const error = new Error(message); error.status = status; throw error; }
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function requireId(value) { if (!uuid(value)) fail('无效记录编号'); return value; }
export function requireProfile(user) { if (!user.nickname) fail('请先设置昵称和头像', 403); }
export async function authenticate(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!/^[a-f0-9]{64}$/.test(token)) fail('请重新登录', 401);
  const { rows } = await pool.query('SELECT u.*,s.support_only FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires_at>now()', [hash(token)]);
  if (!rows.length) fail('登录已过期', 401);
  if(rows[0].closed_at)throw Object.assign(new Error('该账号已注销，请联系管理员'),{status:403,publicCode:'ACCOUNT_CLOSED'});
  return rows[0];
}
export async function login(code,networkHash='',acceptance={}) {
  const support=acceptance.purpose==='existing-orders',resume=acceptance.purpose==='resume';if(!support&&!resume)validateLegalAcceptance(acceptance);
  if (typeof code !== 'string' || !code || code.length > 256) fail('缺少微信登录凭证');
  if (!process.env.WECHAT_APP_ID || !process.env.WECHAT_APP_SECRET) fail('服务器尚未配置微信登录', 503);
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.search = new URLSearchParams({ appid: process.env.WECHAT_APP_ID, secret: process.env.WECHAT_APP_SECRET, js_code: code, grant_type: 'authorization_code' });
  let data;
  try { const res = await fetch(url, { signal: AbortSignal.timeout(8000),redirect:'error' }); if (!res.ok) {await discardResponseBody(res);fail('微信登录服务暂不可用', 502);} data = JSON.parse(await readResponseText(res,131072));if(!data || typeof data!=='object' || Array.isArray(data))fail('微信登录服务暂不可用',502); }
  catch { fail('微信登录服务暂不可用', 502); }
  if (data.errcode || typeof data.openid !== 'string' || !data.openid) fail('微信登录失败，请重试', 401);
  const token = randomBytes(32).toString('hex');
  const user = await transaction(async (db) => {
    const { rows } = support||resume?await db.query('SELECT * FROM users WHERE openid=$1 FOR NO KEY UPDATE',[data.openid]):await db.query('INSERT INTO users(id,openid) VALUES($1,$2) ON CONFLICT(openid) DO UPDATE SET openid=EXCLUDED.openid RETURNING *', [randomUUID(), data.openid]);
    if(!rows.length)throw Object.assign(Error('未找到历史账户，请先主动注册'),{status:404,publicCode:'REGISTRATION_REQUIRED'});
    const found = rows[0];if(found.closed_at)throw Object.assign(new Error('该账号已注销，请联系管理员'),{status:403,publicCode:'ACCOUNT_CLOSED'});
    if(networkHash)await db.query('UPDATE users SET last_network_hash=$2 WHERE id=$1',[found.id,networkHash]);
    await db.query('INSERT INTO wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING', [found.id]);
    await db.query('DELETE FROM sessions WHERE user_id=$1 AND expires_at<=now()', [found.id]);
    await db.query('DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE user_id=$1 ORDER BY expires_at DESC,token_hash OFFSET 19)', [found.id]);
    if(!support&&!resume)await recordLegal(db,found.id,acceptance);
    await db.query("INSERT INTO sessions(token_hash,user_id,expires_at,support_only) VALUES($1,$2,now()+interval '7 days',$3)", [hash(token), found.id,support||(resume&&!currentLegal(found))]);
    return found;
  });
  return { token, userId: user.id };
}
export async function idempotent(db, user, kind, key, body, action) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(key)) fail('缺少有效请求编号');
  const payloadHash = hash(JSON.stringify(body));
  await db.query('INSERT INTO request_keys(user_id,kind,key,payload_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [user.id, kind, key, payloadHash]);
  const { rows } = await db.query('SELECT * FROM request_keys WHERE user_id=$1 AND kind=$2 AND key=$3 FOR UPDATE', [user.id, kind, key]);
  if (rows[0].payload_hash !== payloadHash) fail('请求编号被用于不同操作', 409);
  if (rows[0].result !== null) return rows[0].result;
  const result = await action();
  await db.query('UPDATE request_keys SET result=$4 WHERE user_id=$1 AND kind=$2 AND key=$3', [user.id, kind, key, result]);
  return result;
}
