// Demonstration content only. When publishing a new policy, change its version too.
const version = 'demo-v1';
const operator = '示例运营方';
const contact = {wechat:'', email:''};
const date = '演示版本';
const service = {
  kind:'service', version, title:'用户服务协议', date,
  intro:'本页用于演示协议阅读和版本确认流程。部署者须在提供实际服务前替换全部示例条款。',
  sections:[
    {title:'演示范围', important:true, text:'本地示例商品和订单仅供体验。请勿输入真实联系方式、付款信息或身份证件。'},
    {title:'交易与售后', text:'正式版本需说明运营主体、用户资格、交易流程、费用、退款、争议处理及联系方式。'}
  ]
};
const privacy = {
  kind:'privacy', version, title:'隐私政策', date,
  intro:'这是演示文案。请按实际数据处理情况准备正式隐私政策。',
  sections:[
    {title:'本地演示', important:true, text:'本地演示可能在设备上保存测试记录。请使用虚构信息，体验结束后可清除小程序缓存。'},
    {title:'接入服务端前', text:'请说明账号标识、联系方式、图片、订单及消息的处理目的、保存期限和第三方服务，以及查询、撤回与删除申请的办理方式。'}
  ]
};
module.exports={version,operator,contact,service,privacy};
