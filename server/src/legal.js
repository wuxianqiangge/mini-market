import {createHash} from 'node:crypto';
import documents from '../../shared/legalPolicy.js';
import {pool,transaction} from './db.js';
const reject=message=>{throw Object.assign(Error(message),{status:409,publicCode:'LEGAL_CONSENT_REQUIRED'});};
export const legalVersion=documents.version;
const digest=doc=>createHash('sha256').update(JSON.stringify(doc)).digest('hex');
export function validateLegalAcceptance(body){
 if(body?.serviceAccepted!==true||body?.privacyAccepted!==true||body?.adultConfirmed!==true||body?.serviceVersion!==legalVersion||body?.privacyVersion!==legalVersion)reject('请分别阅读并同意用户服务协议、隐私政策，确认年满18周岁；版本变化时请重新阅读');
}
export function currentLegal(user){return !!user&&!user.closed_at&&!user.support_only&&user.service_version===legalVersion&&user.privacy_version===legalVersion&&!!user.adult_declared_at;}
export function requireCurrentLegal(user){if(!currentLegal(user))reject('新增交易前请确认当前协议及年满18周岁；已有订单售后仍可处理');}
export async function requireTradingConsents(db,buyerId,sellerId){
 const rows=(await db.query('SELECT * FROM users WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',[[buyerId,sellerId]])).rows;
 const buyer=rows.find(u=>u.id===buyerId),seller=rows.find(u=>u.id===sellerId);
 requireCurrentLegal(buyer);
 if(!seller||seller.closed_at||!currentLegal(seller))throw Object.assign(Error('商家需先完成账户协议确认，暂不能新下单或付款；已有订单售后仍可处理'),{status:409});
 return {buyer,seller};
}
export async function publishLegalDocuments(db){
 for(const kind of ['service','privacy']){
  const doc=documents[kind],hash=digest(doc);
  await db.query('INSERT INTO legal_documents(kind,version,content_hash,content) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[kind,legalVersion,hash,doc]);
  const stored=(await db.query('SELECT content_hash FROM legal_documents WHERE kind=$1 AND version=$2',[kind,legalVersion])).rows[0];
  if(stored.content_hash!==hash)throw Error('Published legal version changed');
 }
}
export async function recordLegal(db,userId,body,source='registration'){
 validateLegalAcceptance(body);
 await publishLegalDocuments(db);
 const current=(await db.query('SELECT service_version,privacy_version,adult_declared_at FROM users WHERE id=$1',[userId])).rows[0];
 if(current?.service_version===legalVersion&&current?.privacy_version===legalVersion&&current?.adult_declared_at)return;
 for(const kind of ['service','privacy']){
  const doc=documents[kind],hash=digest(doc);
  await db.query('INSERT INTO legal_consents(user_id,kind,version,content_hash,accepted,source) VALUES($1,$2,$3,$4,true,$5)',[userId,kind,legalVersion,hash,source]);
 }
 await db.query('INSERT INTO legal_consents(user_id,kind,version,content_hash,accepted,source) VALUES($1,$2,$3,$4,true,$5)',[userId,'adult',legalVersion,digest({age:18}),source]);
 await db.query('UPDATE users SET service_version=$2,privacy_version=$2,adult_declared_at=coalesce(adult_declared_at,clock_timestamp()) WHERE id=$1',[userId,legalVersion]);
}
export async function acceptLegal(user,body){return transaction(async db=>{const u=(await db.query('SELECT * FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id])).rows[0];if(!u||u.closed_at)reject('账户不可用');await recordLegal(db,user.id,body,'profile');await db.query('UPDATE sessions SET support_only=false WHERE user_id=$1',[user.id]);return {ok:true};});}
export async function recordPurpose(db,userId,kind,accepted,source){await db.query('INSERT INTO legal_consents(user_id,kind,version,content_hash,accepted,source) VALUES($1,$2,$3,$4,$5,$6)',[userId,kind,legalVersion,digest(documents.privacy),accepted,source]);}
export async function withdrawLegal(user){return transaction(async db=>{const current=(await db.query('SELECT service_version,privacy_version FROM users WHERE id=$1 FOR NO KEY UPDATE',[user.id])).rows[0];if(current?.service_version||current?.privacy_version)await recordPurpose(db,user.id,'registration',false,'withdrawal');await db.query('UPDATE users SET service_version=NULL,privacy_version=NULL,adult_declared_at=NULL,public_profile_at=NULL WHERE id=$1',[user.id]);await db.query('UPDATE sessions SET support_only=true WHERE user_id=$1',[user.id]);return {ok:true};});}
export async function legalVersions(query){const kind=query.get('kind')||'service';if(!['service','privacy'].includes(kind))reject('协议类型无效');const rows=(await pool.query('SELECT version,published_at FROM legal_documents WHERE kind=$1 ORDER BY published_at DESC,version DESC LIMIT 50',[kind])).rows;return rows;}
export async function legalDocument(query){const kind=query.get('kind')||'service';if(!['service','privacy'].includes(kind))reject('协议类型无效');const version=query.get('version');if(!version||version===legalVersion)return documents[kind];const row=(await pool.query('SELECT content FROM legal_documents WHERE kind=$1 AND version=$2',[kind,version])).rows[0];if(!row)throw Object.assign(Error('协议版本不存在'),{status:404});return row.content;}
