export const initialMerchantConfig={enabled:false,state:'trial',templates:{order:{id:'EXAMPLE_TEMPLATE_MERCHANT_ORDER_ONLY',fields:{order:'character_string22',title:'thing43',amount:'amount4',time:'time40',remark:'thing3'}},withdrawal:{id:'EXAMPLE_TEMPLATE_MERCHANT_WITHDRAWAL_ONLY',fields:{amount:'amount1',status:'phrase2',time:'time4',method:'thing3',remark:'thing5'}}}};
const fail=message=>{throw Object.assign(Error(message),{status:400});};
export function validateMerchantConfig(c){
 if(typeof c?.enabled!=='boolean'||!['trial','formal','developer'].includes(c.state))fail('通知开关或版本无效');
 const templates={};for(const kind of ['order','withdrawal']){const t=c.templates?.[kind];if(!t||!/^[A-Za-z0-9_-]{20,128}$/.test(t.id))fail('请填写完整模板ID');const fields=initialMerchantConfig.templates[kind].fields;for(const [key,value]of Object.entries(fields))if(t.fields?.[key]!==value)fail('模板字段与已确认配置不符');templates[kind]={id:t.id,fields:{...fields}};}if(templates.order.id===templates.withdrawal.id)fail('两个通知不能共用模板');return {enabled:c.enabled,state:c.state,templates};
}
export function merchantMessage(config,kind,row){
 const template=config.templates[kind];if(!template)fail('通知类型无效');
 const date=new Date(row.event_at);if(!Number.isFinite(+date))fail('通知时间无效');const at=new Date(+date+8*3600000).toISOString().slice(0,19).replace('T',' ');
 const amount=Number(kind==='order'?row.amount:row.net);if(!Number.isSafeInteger(amount)||amount<1)fail('通知金额无效');
 const short=v=>[...String(v||'商品')].slice(0,20).join('');
 const values={order:'MM'+String(row.public_no).padStart(6,'0'),title:short(row.snapshot?.title),amount:(amount/100).toFixed(2),time:at,status:'提现成功',method:row.payout_channel==='wechat'?'微信零钱':'管理员线下转账',remark:kind==='order'?'买家已付款，请及时交付商品':'通知为扣费后净额，请核对到账'};
 const data={};for(const [key,field]of Object.entries(template.fields))data[field]={value:values[key]};
 return {template_id:template.id,page:kind==='order'?'pages/orders/index?role=seller&orderId='+encodeURIComponent(row.reference_id):'pages/points/index',miniprogram_state:config.state,lang:'zh_CN',data};
}
