const reject=message=>{throw Object.assign(new Error(message),{status:400});};
const short=(v,n)=>[...String(v)].slice(0,n).join('');
export const initialBuyerConfig={enabled:false,state:'trial',templates:{
 delivery:{id:'EXAMPLE_TEMPLATE_BUYER_SHIPMENT_ONLY',fields:{order:'character_string3',title:'thing11',quantity:'number17',time:'date4',remark:'thing7'}},
 refund:{id:'EXAMPLE_TEMPLATE_BUYER_REFUND_ONLY',fields:{order:'character_string2',title:'thing25',amount:'amount1',time:'time5',method:'phrase3'}}}};
export function validateAnnouncement(body){
 if(typeof body?.enabled!=='boolean' || typeof body.text!=='string' || body.text.length>300 || /[<>\u0000-\u0008]/.test(body.text))reject('公告须为300字以内纯文本');
 const next={enabled:body.enabled,text:body.text.trim(),startAt:null,endAt:null};
 for(const key of ['startAt','endAt'])if(body[key]){const t=Date.parse(body[key]);if(!Number.isFinite(t))reject('公告时间无效');next[key]=new Date(t).toISOString();}
 if(next.startAt && next.endAt && next.startAt>=next.endAt)reject('结束时间须晚于开始时间');
 if(next.enabled && !next.text)reject('请填写公告内容');return next;
}
export function announcementView(a,now=Date.now()){
 return {text:a.enabled && (!a.startAt || Date.parse(a.startAt)<=now) && (!a.endAt || Date.parse(a.endAt)>now)?a.text:'',endAt:a.endAt || null};
}
export function validateBuyerConfig(b){
 if(typeof b?.enabled!=='boolean' || !['trial','formal','developer'].includes(b.state))reject('通知开关或版本无效');
 const next={enabled:b.enabled,state:b.state,templates:{}};
 const types={order:['character_string'],title:['thing'],quantity:['number'],time:['date','time'],remark:['thing'],amount:['amount'],method:['phrase']};
 for(const kind of ['delivery','refund']){
  const t=b.templates?.[kind],keys=kind==='delivery'?['order','title','quantity','time','remark']:['order','title','amount','time','method'];
  if(!t || !/^[A-Za-z0-9_-]{20,128}$/.test(t.id))reject('请填写完整模板ID');
  const fields={};for(const key of keys){const f=t.fields?.[key];if(typeof f!=='string' || !types[key].some(prefix=>new RegExp('^'+prefix+'[1-9][0-9]{0,3}$').test(f)))reject('模板字段类型不匹配：'+key);fields[key]=f;}
  if(new Set(Object.values(fields)).size!==keys.length)reject('模板字段不能重复');next.templates[kind]={id:t.id,fields};
 }
 if(next.templates.delivery.id===next.templates.refund.id)reject('两个场景不能使用同一模板');return next;
}
export function buyerMessage(config,kind,row){
 const template=config.templates[kind];if(!template)reject('通知类型无效');
 const t=new Date(row.created_at);if(!Number.isFinite(+t))reject('通知时间无效');
 const at=new Date(+t+8*3600000).toISOString().slice(0,19).replace('T',' ');
 const price=Number(row.price);if(!Number.isSafeInteger(price) || price<0)reject('退款金额无效');
 const values={order:'MM'+String(row.public_no).padStart(6,'0'),title:short(row.snapshot.title,20),quantity:'1',time:at,remark:'请核对商品，实际收到后再确认',amount:(price/100).toFixed(2),method:'原路退回'};
 const data={};for(const [key,field] of Object.entries(template.fields))data[field]={value:field.startsWith('date')?at.slice(0,10):values[key]};
 return {template_id:template.id,page:'pages/orders/index?role=buyer&orderId='+encodeURIComponent(row.order_id),miniprogram_state:config.state,lang:'zh_CN',data};
}
export function sendOutcome(error,attempts=1){
 const code=Number(error?.wechatCode);
 if(!Number.isSafeInteger(code) || !code)return {status:'unknown',code:'NETWORK_UNKNOWN'};
 if(code===-1 && attempts<4)return {status:'pending',code:String(code),delay:Math.min(900,30*2**attempts)};
 return {status:'failed',code:String(code)};
}
