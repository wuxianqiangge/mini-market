import {pool,transaction} from './db.js';
import {fail} from './security.js';
import {validateAnnouncement,announcementView,validateBuyerConfig} from './buyerReminderPolicy.js';
import {validateMerchantConfig} from './merchantReminderPolicy.js';
const cache=new Map();
export async function siteSetting(key,{fresh=false}={}){
 const old=cache.get(key);if(!fresh && old && old.expires>Date.now())return old.promise;
 const entry={expires:Date.now()+60000,promise:null};
 entry.promise=pool.query('SELECT settings,revision FROM site_settings WHERE key=$1',[key]).then(r=>{if(!r.rows[0])throw new Error('Missing site setting');return r.rows[0];}).catch(e=>{if(cache.get(key)===entry)cache.delete(key);throw e;});
 cache.set(key,entry);return entry.promise;
}
export async function saveSiteSetting(key,body,actor){
 const settings=key==='announcement'?validateAnnouncement(body.settings):key==='merchant_notifications'?validateMerchantConfig(body.settings):validateBuyerConfig(body.settings);
 if(!Number.isSafeInteger(body.revision) || body.revision<1)fail('请先读取当前设置');
 const result=await transaction(async db=>{
  const r=await db.query('UPDATE site_settings SET settings=$2,revision=revision+1,updated_at=now() WHERE key=$1 AND revision=$3 RETURNING settings,revision',[key,settings,body.revision]);
  if(!r.rowCount)fail('设置已变化，请重新读取后保存',409);
  await db.query('INSERT INTO platform_audit(actor,action,details) VALUES($1,$2,$3)',[actor,key+'-updated',{revision:r.rows[0].revision,settings}]);return r.rows[0];
 });cache.delete(key);return result;
}
export async function publicAnnouncement(){return announcementView((await siteSetting('announcement')).settings);}
export async function buyerSubscriptionConfig(){
 const c=(await siteSetting('buyer_notifications')).settings;
 return {enabled:c.enabled && Boolean(process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET),templates:c.enabled?Object.fromEntries(Object.entries(c.templates).map(([k,v])=>[k,v.id])):{}};
}
