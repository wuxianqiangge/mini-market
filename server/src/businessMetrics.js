const fields = {
  boughtCount:'bought_count', boughtMinor:'bought_minor', soldCount:'sold_count', soldMinor:'sold_minor',
  refundedBoughtCount:'refunded_bought_count', refundedBoughtMinor:'refunded_bought_minor',
  refundedSoldCount:'refunded_sold_count', refundedSoldMinor:'refunded_sold_minor',
  bought30Count:'bought30_count', bought30Minor:'bought30_minor', sold30Count:'sold30_count', sold30Minor:'sold30_minor',
  shipping30Count:'shipping30_count', shipping30Ms:'shipping30_ms',
};
export function businessWindow(asOf = new Date()) {
  const shifted = new Date(+asOf + 8*3600000);
  const today = shifted.toISOString().slice(0,10);
  shifted.setUTCDate(shifted.getUTCDate()-29);
  return {today,from:shifted.toISOString().slice(0,10)};
}
export async function businessSummary(db,userIds,{asOf=new Date()}={}) {
  if(!userIds.length)return new Map();
  const {today,from}=businessWindow(asOf);
  const {rows}=await db.query(`SELECT t.*,u.id user_id,
    coalesce(j.ready,false) ready,d.bought30_count,d.bought30_minor,d.sold30_count,d.sold30_minor,d.shipping30_count,d.shipping30_ms
    FROM users u LEFT JOIN business_user_totals t ON t.user_id=u.id
    LEFT JOIN merchant_job_state j ON j.kind='orders'
    LEFT JOIN LATERAL (SELECT sum(bought_count)::text bought30_count,sum(bought_minor)::text bought30_minor,
      sum(sold_count)::text sold30_count,sum(sold_minor)::text sold30_minor,
      sum(shipping_count)::text shipping30_count,sum(shipping_ms)::text shipping30_ms
      FROM business_user_days WHERE user_id=u.id AND day BETWEEN $2::date AND $3::date) d ON true
    WHERE u.id=ANY($1::uuid[])`,[userIds,from,today]);
  const byId=new Map(rows.map(r=>[r.user_id,r]));
  return new Map(userIds.map(id=>{const r=byId.get(id)||{};return [id,{ready:r.ready===true,...Object.fromEntries(Object.entries(fields).map(([out,col])=>[out,String(r[col]??'0')]))}];}));
}
export async function platformFeeSummary(db,{asOf=new Date()}={}) {
  const {from,today}=businessWindow(asOf);
  const {rows}=await db.query(`SELECT coalesce(j.ready,false) ready,t.paid_amount_minor,t.net_paid_minor,t.fees_minor,t.pending_fees_minor,
    (SELECT coalesce(sum(fees_minor),0)::text FROM business_fee_days WHERE day BETWEEN $1::date AND $2::date) fees30_minor
    FROM (VALUES(1)) x(id) LEFT JOIN business_platform_totals t ON t.id=x.id
    LEFT JOIN merchant_job_state j ON j.kind='withdrawals'`,[from,today]);
  const r=rows[0]||{};
  return {ready:r.ready===true,...Object.fromEntries(['paidAmountMinor','netPaidMinor','feesMinor','fees30Minor','pendingFeesMinor'].map(k=>[k,String(r[k.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())]??'0')]))};
}
