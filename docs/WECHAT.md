# 小程序与微信服务配置

## 连接自建服务

1. 按 [部署说明](../deploy/README.md) 建好后端。用浏览器访问自己域名下的 `/health`，确认 HTTPS 证书正常且返回 `{"ok":true}`。
2. 在本地 `project.config.json` 设置自己的小程序 AppID，将同一个值填入服务器的 `WECHAT_APP_ID`。仅在服务器上填写 `WECHAT_APP_SECRET`。
3. 将 `utils/marketConfig.js` 的 `mode` 改为 `server`，`baseUrl` 填写与服务端 `PUBLIC_BASE_URL` 相同的 HTTPS 源地址，不带末尾斜杠或 `/api`。
4. 在小程序管理平台配置对应的请求、上传和下载域名。使用实时通知时还需配置同域名的 WSS 连接。重新执行 `npm run package:prepare` 后在开发者工具中编译，用真机验证登录、上传、消息接收与断线恢复。
5. 若先前运行过演示，请在测试设备清理演示缓存。正式环境与体验环境使用不同的数据库、图片目录及凭据。

## 运营信息

| 文件或入口 | 需要配置的内容 |
| --- | --- |
| `shared/legalPolicy.js` | 运营方、联系方式、服务协议及隐私说明。正式发布时使用新的版本号，前后端同步部署 |
| `pages/setting/platformInfo.js` | 按实际情况填写域名和备案展示信息 |
| `utils/officialAccount.js` | 可选。填写服务号名称、原始 ID 和本地二维码路径，三个字段全部填写后展示。若添加二维码，重新打包并确认它在上传清单内 |
| 管理后台的平台设置 | 客服、交易规则、费率、买卖双方订阅提醒模板和实际环境 |
| `PHONE_ENCRYPTION_KEY` | 一次生成的 64 位十六进制密钥。妥善备份并保持稳定，密钥丢失会导致原密文无法解密 |

勾选手机号必填前，先验证对应小程序权限以及测试账号授权流程。买家和商家订阅模板初始关闭，带有 `EXAMPLE_TEMPLATE_` 的值为占位符。使用自己的模板 ID，并按模板实际字段核对 `buyerReminderPolicy.js` 与 `merchantReminderPolicy.js`。委托接单提醒另需填写 `COMMISSION_TEMPLATE_ID` 并启用 `COMMISSION_NOTIFICATIONS_ENABLED`。

## 支付和提现

支付与商户转账均需部署者自己配置渠道和权限。先保持模板内开关为 `false`，在隔离环境完成验收。

- 在服务器配置商户号、证书序列号、API v3 密钥、微信支付公钥 ID 和密钥文件。私钥与公钥字段填服务器绝对路径，确保服务账号可以读取。密钥文件放在仓库、图片目录和静态资源目录之外。
- 支付及退款回调分别位于 `/api/payments/wechat/payment-notify` 和 `/api/payments/wechat/refund-notify`。转账授权通知位于 `/api/payments/wechat/payout-authorization-notify`。这些路径使用 `PUBLIC_BASE_URL` 的 HTTPS 域名，反向代理须保留请求体和验签头。
- 收款涉及 `WECHAT_PAY_PRODUCT_CONFIRMED`、`WECHAT_PAY_ENABLED`。测试账号开关 `WECHAT_PAY_TEST_ENABLED` 和名单 `WECHAT_PAY_TEST_USER_IDS` 仍可能触发真实资金操作。仅在确认商户业务适用且具备权限后配置。
- 自动转账由 `WECHAT_PAYOUT_ENABLED`、`WECHAT_PAYOUT_SCENE_CONFIRMED` 和后台渠道设置共同控制。当前逻辑仅适配场景号 `1009`。请先确认商户实际场景、单笔与日累计限额，模板金额单位为分。
- 上线前用两个测试账号逐项验收下单、付款、取消、发货、收货、退款、重复通知、异常查单、提现与对账。记录渠道返回与后台状态，避免在结果未知时重复打款。

