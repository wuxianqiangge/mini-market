import {configuredWechatClient} from './wechatPay.js';
const base='/v3/fund-app/mch-transfer';
const checked=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9]{1,32}$/.test(value))throw Error('微信转账单号无效');return value;};
export function createWechatPayoutClient(client,config){
 const call=(method,p,data)=>client.signedRequest(method,base+p,data);
 return {
  createAuthorization({outNo,openid,name}){
   if(!openid||typeof name!=='string'||!name.trim())throw Error('收款授权信息无效');
   return call('POST','/user-confirm-authorization',{out_authorization_no:checked(outNo),appid:config.appId,openid,transfer_scene_id:'1009',user_display_name:[...name].slice(0,32).join(''),user_recv_perception:'货款',authorization_notify_url:config.publicBaseUrl+'/api/payments/wechat/payout-authorization-notify'});
  },
  queryAuthorization(outNo){return call('GET','/user-confirm-authorization/out-authorization-no/'+checked(outNo)+'?is_display_authorization=true');},
  closeAuthorization(outNo){return call('POST','/user-confirm-authorization/out-authorization-no/'+checked(outNo)+'/close');},
  queryTransfer(outNo){return call('GET','/transfer-bills/out-bill-no/'+checked(outNo));},
  transfer(a){
   if(!Number.isSafeInteger(a.net)||a.net<10||a.scene_id!=='1009'||!a.product_summary||[...a.product_summary].length>32)throw Error('转账金额或商品报备无效');
   return call('POST','/transfer-bills/transfer',{appid:config.appId,out_bill_no:checked(a.out_bill_no),out_authorization_no:checked(a.authorization_no),transfer_scene_id:a.scene_id,transfer_amount:a.net,transfer_remark:'开源集市货款结算',user_recv_perception:'货款',transfer_scene_report_infos:[{info_type:'采购商品名称',info_content:a.product_summary}]});
  }
 };
}
export async function configuredWechatPayoutClient(){return createWechatPayoutClient(await configuredWechatClient(),{appId:process.env.WECHAT_APP_ID,merchantId:process.env.WECHAT_PAY_MCH_ID,publicBaseUrl:process.env.PUBLIC_BASE_URL});}
