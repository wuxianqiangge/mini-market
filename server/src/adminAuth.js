import { randomBytes, createHash, createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive=promisify(scrypt);
const digest=value=>createHash('sha256').update(value).digest('hex');
const cookieName='__Host-market_admin';
const equal=(a,b)=>typeof a==='string' && typeof b==='string' && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
export function validPassword(value){return typeof value==='string' && Array.from(value).length>=15 && Array.from(value).length<=128 && Buffer.byteLength(value)<=512 && !/[\r\n\0]/.test(value);}
export async function verifyPassword(password,encoded){
 if(!validPassword(password) || typeof encoded!=='string')return false;
 const match=/^scrypt:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(encoded);if(!match)return false;
 const key=await derive(password,Buffer.from(match[1],'hex'),32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
 return timingSafeEqual(key,Buffer.from(match[2],'hex'));
}
export function createAdminAuth({pool,env=process.env,now=()=>Date.now(),verify=verifyPassword}){
 const sessions=new Map();let busy=0;
 const reject=(message,status=401,code)=>{const error=new Error(message);error.status=status;error.publicCode=code;throw error;};
 const origin=req=>{if(req.headers.origin!==env.PUBLIC_BASE_URL)reject('后台请求来源无效，请刷新页面',403);};
 const cookie=(res,value,expire=false)=>res.setHeader('Set-Cookie',`${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict${expire?'; Max-Age=0':''}`);
 const csrf=token=>createHmac('sha256',env.ADMIN_TOKEN).update('admin-csrf:'+token).digest('hex');
 function tokenOf(req){const values=(req.headers.cookie || '').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookieName+'='));return values.length===1?values[0].slice(cookieName.length+1):'';}
 function clean(){for(const [key,value] of sessions)if(value.expires<=now() || value.last+1800000<=now())sessions.delete(key);}
 function authenticate(req,write=false,touch=true){
  clean();const token=tokenOf(req),session=/^[a-f0-9]{64}$/.test(token)?sessions.get(digest(token)):null;
  if(!session)reject('登录已过期，请重新登录');
  if(write){origin(req);if(!equal(req.headers['x-csrf-token'],csrf(token)))reject('后台请求校验失败，请刷新页面',403);}
  if(touch)session.last=now();return {...session,token,csrf:csrf(token)};
 }
 async function credentials(req,body,session=null){
  origin(req);
  if(!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD_HASH)reject('后台账号尚未配置',503);
  if(busy>=2)reject('登录繁忙，请稍后再试',429);
  busy++;
  const ip=digest(env.ADMIN_TOKEN+':admin-ip:'+(req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown'));
  try{
   let attempt;
   if(session){
    // Only reauth() supplies the live session, after cookie/origin/CSRF checks.
    // Count successes too: a valid password never resets this rolling budget.
    session.reauthAttempts=(session.reauthAttempts||[]).filter(at=>at>now()-900000);
    if(session.reauthAttempts.length>=5)reject('密码验证过于频繁，请15分钟后重试',429);
    session.reauthAttempts.push(now());
    // Preserve the audit without spending the anonymous login budget.
    attempt=(await pool.query('INSERT INTO admin_login_attempts(ip_hash) VALUES($1) RETURNING id',['reauth:'+ip])).rows[0].id;
   }else{
    // Anonymous admission counts persist across restarts.
    const db=await pool.connect();
    try{
     await db.query('BEGIN');await db.query("SELECT pg_advisory_xact_lock(77491526)");
     const {rows}=await db.query("SELECT count(*) total,count(*) FILTER(WHERE ip_hash=$1) ip FROM admin_login_attempts WHERE created_at>now()-interval '15 minutes' AND ip_hash NOT LIKE 'reauth:%'",[ip]);
     if(Number(rows[0].total)>=30 || Number(rows[0].ip)>=10)reject('登录尝试过多，请15分钟后重试',429);
     attempt=(await db.query('INSERT INTO admin_login_attempts(ip_hash) VALUES($1) RETURNING id',[ip])).rows[0].id;
     await db.query('COMMIT');
    }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
   }
   const passwordOK=await verify(body.password,env.ADMIN_PASSWORD_HASH);
   const ok=typeof body.username==='string' && equal(digest(body.username),digest(env.ADMIN_USERNAME)) && passwordOK;
   await pool.query('UPDATE admin_login_attempts SET success=$2 WHERE id=$1',[attempt,ok]);
   if(!ok)reject('账号或密码错误');
   return 'admin:'+env.ADMIN_USERNAME;
  }finally{busy--;}
 }
 return {
  authenticate,
  async login(req,res,body){const actor=await credentials(req,body);clean();while(sessions.size>=5)sessions.delete(sessions.keys().next().value);const token=randomBytes(32).toString('hex');sessions.set(digest(token),{actor,last:now(),verified:now(),expires:now()+14400000});cookie(res,token);return {actor,csrf:csrf(token)};},
  session(req){const value=authenticate(req);return {actor:value.actor,csrf:value.csrf};},
  async reauth(req,body){const value=authenticate(req,true),key=digest(value.token);await credentials(req,{...body,username:env.ADMIN_USERNAME},sessions.get(key));authenticate(req,true,false);sessions.get(key).verified=now();return {ok:true};},
  logout(req,res){const value=authenticate(req,true);sessions.delete(digest(value.token));cookie(res,'',true);return {ok:true};},
  authorize(req,{touch=true}={}){const value=authenticate(req,req.method!=='GET',touch);if(req.method!=='GET' && now()-value.verified>600000)reject('此操作需要再次验证密码',403,'ADMIN_REAUTH');return value.actor;},
 };
}
