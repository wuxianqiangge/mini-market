import {pool,transaction} from './db.js';
import {fail} from './security.js';

// One small, shared read per process per five seconds; no timer and no goods scan.
export function createGoodsVisibility({read,write,now=Date.now}={}){
 let cached=null,epoch=0;
 async function config({fresh=false}={}){
  if(!fresh&&cached&&cached.expires>now())return cached.promise;
  const generation=epoch,entry={expires:now()+5000,promise:null};
  entry.promise=Promise.resolve().then(()=>read()).then(row=>row||{settings:{hidden:false,until:null},revision:0}).catch(error=>{if(cached===entry)cached=null;throw error;});
  if(generation===epoch)cached=entry;
  return entry.promise;
 }
 async function hidden(){const {settings}=await config();return settings.hidden===true&&(!Number.isFinite(Date.parse(settings.until))||Date.parse(settings.until)>now());}
 async function save(body,actor){
  if(typeof body?.hidden!=='boolean'||!Number.isInteger(body.hours)||body.hours<1||body.hours>168||!Number.isSafeInteger(body.revision)||body.revision<0)fail('请选择隐藏开关及1—168小时有效期，并重新读取配置');
  const settings={hidden:body.hidden,until:body.hidden?new Date(now()+body.hours*3600000).toISOString():null};
  const result=await write({settings,revision:body.revision},actor);
  epoch++;cached={expires:now()+5000,promise:Promise.resolve(result)};return result;
 }
 return {config,hidden,save};
}
export const goodsVisibility=createGoodsVisibility({
 read:async()=> (await pool.query("SELECT settings,revision FROM site_settings WHERE key='goods_visibility'")).rows[0],
 write:({settings,revision},actor)=>transaction(async db=>{
  const result=revision===0?
   await db.query("INSERT INTO site_settings(key,settings) VALUES('goods_visibility',$1) ON CONFLICT DO NOTHING RETURNING settings,revision",[settings]):
   await db.query("UPDATE site_settings SET settings=$1,revision=revision+1,updated_at=now() WHERE key='goods_visibility' AND revision=$2 RETURNING settings,revision",[settings,revision]);
  if(!result.rowCount)fail('商品展示设置已变化，请重新读取',409);
  await db.query("INSERT INTO platform_audit(actor,action,details) VALUES($1,'goods-visibility-updated',$2)",[actor,{...settings,revision:result.rows[0].revision}]);
  return result.rows[0];
 })
});
export async function requireGoodsVisible(){if(await goodsVisibility.hidden())fail('商品展示暂时关闭，请稍后再试。已有订单可继续处理。',503);}
