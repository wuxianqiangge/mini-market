export async function tracePayoutSources(roots,expected,load){
 const reasons=[],orders=new Set(),names=new Set(),done=new Set();let nodes=0,code='WITHDRAWAL_SOURCE_INVALID',limitKind;
 const bad=(reason,kind)=>{if(!reasons.includes(reason))reasons.push(reason);if(kind){code='WITHDRAWAL_SOURCE_COMPLEXITY';limitKind=kind;}};
 if(roots.length>200)return {ok:false,code:'WITHDRAWAL_SOURCE_LIMIT',limitKind:'roots',maxAmountMinor:Number(roots.slice(0,200).reduce((s,l)=>s+BigInt(l.amount),0n)),reasons:['提现来源批次过多，请降低申请金额后分次申请'],orderCodes:[],productSummary:''};
 if(!roots.length||roots.reduce((s,l)=>s+BigInt(l.amount),0n)!==BigInt(expected))return {ok:false,code,reasons:['提现来源分配不一致'],orderCodes:[],productSummary:''};
 await load.prepare?.(roots);
 async function visit(l,depth,path){
  if(!l){bad('提现来源记录缺失，请联系管理员核查');return;}
  if(depth>20){bad('收益来源层级较深，请联系管理员核查','depth');return;}
  if(path.has(l.id)){bad('来源记录存在循环');return;}if(done.has(l.id))return;
  if(++nodes>200){bad('本次收益来源较复杂，请降低金额或联系管理员核查','nodes');return;}
  if(l.source_kind!=='sale-completed'){bad('包含缺少微信付款来源的人工或历史积分，请联系管理员核查');return;}
  if(l.held){bad('相关收益存在风险冻结');return;}
  const o=await load.order(l.source_reference);if(!o||o.seller_id!==l.user_id){bad('来源订单归属不一致');return;}
  orders.add('MM'+String(o.public_no).padStart(6,'0'));
  if(o.status!=='COMPLETED'||o.risk_hold||o.dispute_status==='open'||o.refunded){bad('关联订单未完成、退款中或存在风险');return;}
  const cash=BigInt(o.payment_wechat||0),offset=BigInt(o.payment_withdrawable||0);
  if(BigInt(o.payment_spendable)!==cash||cash+offset!==BigInt(o.price)||(cash>0n&&BigInt(o.receipt_amount||0)!==cash)){bad('订单缺少匹配的微信付款凭据');return;}
  names.add(o.snapshot?.title||o.snapshot?.name||'');
  const allocations=await load.allocations(o.id,o.buyer_id);
  if(allocations.length>200){bad('关联订单的抵扣来源较多，请联系管理员核查','allocations');return;}
  if(allocations.reduce((s,a)=>s+BigInt(a.amount),0n)!==offset){bad('订单抵扣来源不一致');return;}
  await load.prepare?.(allocations.slice(0,Math.max(0,200-nodes)));
  const next=new Set(path).add(l.id);
  for(const a of allocations){if(a.user_id!==o.buyer_id){bad('抵扣来源归属不一致');continue;}await visit(a,depth+1,next);if(reasons.length)return;}
  done.add(l.id);
 }
 for(const l of roots){await visit(l,0,new Set());if(reasons.length)break;}
 const productSummary=[...[...names].filter(Boolean).join('、')].slice(0,32).join('');if(!productSummary)bad('缺少真实商品名称');
 return {ok:!reasons.length,...(reasons.length?{code,...(limitKind?{limitKind}:{})}:{}),reasons,orderCodes:[...orders],productSummary};
}
// Each check owns its cache; never reuse a past passing result for a new payout.
function sourceLoader(db){
 const orders=new Map(),allocations=new Map();
 async function prepare(lots){
  const ids=[...new Set(lots.filter(l=>l?.source_kind==='sale-completed').map(l=>l.source_reference))].filter(id=>!orders.has(id));
  for(let i=0;i<ids.length;i+=32){
   const batch=ids.slice(i,i+32),{rows}=await db.query(`SELECT o.*,r.amount::text receipt_amount,EXISTS(SELECT 1 FROM wechat_refunds f WHERE f.order_id=o.id) refunded,
    EXISTS(SELECT 1 FROM fund_allocations f WHERE f.reference=o.id AND f.user_id=o.buyer_id AND f.kind='purchase') has_allocations
    FROM orders o LEFT JOIN wechat_payment_receipts r ON r.order_id=o.id WHERE o.id=ANY($1::uuid[])`,[batch]);
   for(const id of batch)orders.set(id,null);for(const o of rows){orders.set(o.id,o);if(!o.has_allocations)allocations.set(o.id,[]);}
  }
 }
 return {prepare,order:async id=>{if(!orders.has(id))await prepare([{source_kind:'sale-completed',source_reference:id}]);return orders.get(id);},allocations:async(id,buyer)=>{
  if(orders.get(id)?.buyer_id!==buyer)return [];
  if(!allocations.has(id))allocations.set(id,(await db.query(`SELECT l.*,a.amount::text FROM fund_allocations a JOIN income_lots l ON l.id=a.lot_id
   WHERE a.reference=$1 AND a.user_id=$2 AND a.kind='purchase' ORDER BY a.id LIMIT 201`,[id,buyer])).rows);
  return allocations.get(id);
 }};
}
export async function checkPayoutRoots(db,w,roots){
 const invalid=reason=>({ok:false,code:'WITHDRAWAL_SOURCE_INVALID',reasons:[reason],orderCodes:[],productSummary:''});
 if(roots.some(l=>l.user_id!==w.user_id))return invalid('提现来源归属错误');
 if(roots.some(l=>!l.unlock_at||!Number.isFinite(new Date(l.unlock_at).getTime())||new Date(l.unlock_at).getTime()>Date.now()))return invalid('提现收益仍在冷静期');
 return tracePayoutSources(roots,w.amount,sourceLoader(db));
}
export async function assertWithdrawalSources(db,userId,amount,roots){
 const report=await checkPayoutRoots(db,{user_id:userId,amount},roots);
 if(!report.ok)throw Object.assign(new Error(report.reasons.join('；')+'；本次申请未提交，积分未冻结'),{status:409,publicCode:report.code,...(Number.isSafeInteger(report.maxAmountMinor)&&report.maxAmountMinor>0?{maxAmountMinor:report.maxAmountMinor}:{})});
 return report;
}
export async function checkPayoutSources(db,w){
 const roots=(await db.query("SELECT l.*,a.amount::text FROM fund_allocations a JOIN income_lots l ON l.id=a.lot_id WHERE a.user_id=$1 AND a.reference=$2 AND a.kind='withdrawal' ORDER BY a.id LIMIT 201",[w.user_id,w.id])).rows;
 return checkPayoutRoots(db,w,roots);
}
