import {requireCurrentLegal,legalVersion,recordPurpose} from './legal.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { pool, transaction } from './db.js';
import { fail, requireId } from './security.js';
import { sharedWechatApi } from './wechatApi.js';
export function phoneConfigurationStatus() {
  const credentialsConfigured = Boolean(process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET);
  const encryptionConfigured = /^[a-f0-9]{64}$/i.test(process.env.PHONE_ENCRYPTION_KEY || '');
  return { credentialsConfigured, encryptionConfigured, configured: credentialsConfigured && encryptionConfigured,
    required: process.env.PHONE_AUTH_REQUIRED === 'true' };
}
function encryptionKey() {
  if (!phoneConfigurationStatus().encryptionConfigured) fail('手机号服务尚未配置', 503);
  return Buffer.from(process.env.PHONE_ENCRYPTION_KEY, 'hex');
}
function api() {
  if (!phoneConfigurationStatus().configured) fail('手机号服务尚未配置', 503);
  return sharedWechatApi();
}
function encryptPhone(phone, userId, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`user-phone:v1:${userId}`));
  const ciphertext = Buffer.concat([cipher.update(phone, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}
function decryptPhone(value, userId) {
  try {
    const [version, iv, tag, ciphertext, extra] = String(value).split('.');
    if (version !== 'v1' || extra !== undefined || !iv || !tag || !ciphertext) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`user-phone:v1:${userId}`));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  } catch { fail('手机号暂时无法读取', 503); }
}
export async function bindPhone(user, body) {
  requireId(user?.id);requireCurrentLegal(user);if(body?.phoneConsent!==true||body?.privacyVersion!==legalVersion)fail('请先确认手机号处理用途',409);
  if (!body || Object.keys(body).some(key => !['code','phoneConsent','privacyVersion'].includes(key)) || typeof body.code !== 'string' ||
      !body.code.trim() || body.code.length > 256 || /[\s\u0000-\u001f]/.test(body.code)) fail('请重新获取微信手机号授权');
  await recordPurpose(pool,user.id,'phone',true,'phone');
  const key = encryptionKey();
  const provider = api();
  const codeHash = createHash('sha256').update(body.code).digest('hex');
  const claim = await pool.query('INSERT INTO phone_authorization_codes(code_hash,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING code_hash', [codeHash, user.id]);
  if (!claim.rowCount) fail('该授权已使用，请重新授权', 409);
  const data = await provider.request('/wxa/business/getuserphonenumber', { code: body.code });
  const info = data.phone_info;
  const timestamp = info?.watermark?.timestamp;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!info || info.watermark?.appid !== process.env.WECHAT_APP_ID ||
      !Number.isInteger(timestamp) || timestamp < nowSeconds - 300 || timestamp > nowSeconds + 60 ||
      typeof info.purePhoneNumber !== 'string' || !/^[0-9]{5,15}$/.test(info.purePhoneNumber) ||
      typeof info.countryCode !== 'string' || !/^[0-9]{1,4}$/.test(info.countryCode)) fail('微信手机号授权无效，请重新授权', 502);
  const number = info.purePhoneNumber;
  const phone = `+${info.countryCode}${number}`;
  const masked = `+${info.countryCode} ${number.slice(0, 3)}${'*'.repeat(Math.max(1, number.length - 7))}${number.slice(-4)}`;
  const ciphertext = encryptPhone(phone, user.id, key);
  const saved=await pool.query('UPDATE users SET phone_ciphertext=$2,phone_masked=$3,phone_verified_at=now() WHERE id=$1 AND closed_at IS NULL', [user.id, ciphertext, masked]);if(!saved.rowCount)fail('该账号已注销',403);
  return { phoneBound: true, phoneMasked: masked };
}
export async function requireVerifiedPhone(user) {
  if (process.env.PHONE_AUTH_REQUIRED !== 'true') return;
  requireId(user?.id);
  const { rows } = await pool.query('SELECT phone_verified_at FROM users WHERE id=$1', [user.id]);
  if (!rows[0]?.phone_verified_at) fail('买卖前请先授权绑定手机号', 403);
}
// The route must authenticate an administrator and require recent reauthentication.
export async function revealPhone(userId, actor, reason) {
  requireId(userId);
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 200) fail('请重新登录管理后台', 401);
  if (typeof reason !== 'string' || !reason.trim() ||
      /[\u0000-\u001f]/.test(reason) || /(?:\d[\s()+-]*){7,}/.test(reason)) fail('请填写查询原因，请勿填写手机号');
  return transaction(async db => {
    const { rows } = await db.query('SELECT phone_ciphertext,phone_verified_at FROM users WHERE id=$1', [userId]);
    if (!rows[0]?.phone_verified_at || !rows[0].phone_ciphertext) fail('该用户尚未绑定手机号', 404);
    const phone = decryptPhone(rows[0].phone_ciphertext, userId);
    await db.query("INSERT INTO platform_audit(actor,action,reference,details) VALUES($1,'user-phone-revealed',$2,$3)", [actor, userId, { reason: reason.trim() }]);
    return { phone };
  });
}

// Only the authenticated admin users route may call this; audit commits before returning numbers.
export async function adminPhoneNumbers(rows, actor) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 200) fail('请重新登录管理后台', 401);
  const bound = rows.filter(row => row.phone_verified_at);
  if (!bound.length) return new Map();
  return transaction(async db => {
    const numbers = new Map(bound.map(row => [row.id, decryptPhone(row.phone_ciphertext, row.id)]));
    await db.query("INSERT INTO platform_audit(actor,action,details) VALUES($1,'user-phone-list-viewed',$2)",
      [actor, { userIds: bound.map(row => row.id), count: bound.length, purpose: '后台用户管理联系' }]);
    return numbers;
  });
}
