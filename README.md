# 开源集市 · Mini Market

微信小程序交易系统，包含商品发布、委托悬赏、聊天、订单和收益管理。仓库同时提供小程序、Node.js 接口、网页管理后台、PostgreSQL 数据库结构和部署模板。

**第一次读源码？** 先看 [从第一张商品卡片读懂开源集市](docs/START.md)，跟着改一句首页文案。想按按钮找文件，可以直接打开 [16 个界面的图解与代码定位](docs/SCREENS.md)。

下载并解压完整项目后，双击 `docs/tour.html` 可离线翻看图解、试改搜索提示、复制代码查找词。在线浏览 GitHub 时，请使用上面的图文链接。

<p>
  <img src="docs/guide/home.png" width="23%" alt="逛逛页面">
  <img src="docs/guide/bounty.png" width="23%" alt="委托悬赏页面">
  <img src="docs/guide/message.png" width="23%" alt="消息页面">
  <img src="docs/guide/my.png" width="23%" alt="我的页面">
</p>

[逛逛](docs/SCREENS.md#home)　·　[委托悬赏](docs/SCREENS.md#bounty)　·　[消息](docs/SCREENS.md#message)　·　[我的](docs/SCREENS.md#my)

## 管理后台

[订单和投诉](docs/SCREENS.md#orders) · [平台设置](docs/SCREENS.md#settings) · [商品管理](docs/SCREENS.md#products) · [积分流水与对账](docs/SCREENS.md#ledger) · [全部 12 个菜单](docs/SCREENS.md#overview)

![管理后台交易概览示意图](docs/guide/overview.png)

上图按开源模板和示例数据离线渲染。小程序图片模拟页面布局，管理后台以示例数据展示主要区域。实际界面取决于设备、登录状态和部署配置。

[部署服务端](deploy/README.md) · [微信配置](docs/WECHAT.md) · [测试指南](docs/TESTING.md) · [安全说明](SECURITY.md) · [MIT 许可证](LICENSE)

## 先跑本地演示

准备 Node.js 24、npm 和微信开发者工具。在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run package:prepare
```

使用微信开发者工具导入项目根目录，即包含 `app.json` 和 `project.config.json` 的目录。保留默认的游客配置，或在本地使用自己的测试 AppID。编译后从首页查看示例商品，再进入商品详情和个人中心。

- 前端默认使用 `utils/marketConfig.js` 中的 `demo` 模式，示例数据在 `utils/market.js`。本地体验无需配置生产凭据，请使用虚构资料。
- 构建脚本从锁定版本的 TDesign 生成 `miniprogram_npm/` 和分包组件，更新分包 JSON 与项目打包排除项。修改页面或组件后请重新运行。构建生成的依赖目录不需要提交。
- 需要网页后台、委托悬赏、跨账号消息或真实登录时，请按 [从空库部署](deploy/README.md) 搭建服务端，再配置 [小程序与微信服务](docs/WECHAT.md)。支付与自动提现默认关闭。

## 项目组成

| 目录 | 内容 |
| --- | --- |
| `pages/`、`components/`、`custom-tab-bar/` | 首页、商品、委托、订单、消息、个人中心和公共组件 |
| `utils/` | 示例市场、服务端适配、订阅提醒、实时同步和分享 |
| `shared/legalPolicy.js` | 前后端共用的协议版本、运营方和联系方式示例 |
| `server/src/` | HTTP 接口、WebSocket、商家管理、订单、支付退款、审核与对账 |
| `server/admin-login.html`、`server/admin.html` | 登录页和管理工作台，由后台服务提供 |
| `server/schema.sql`、`server/migrations/` | 基础表和 65 个有序迁移文件，统一由迁移程序加载 |
| `deploy/` | Nginx、systemd、数据库授权、备份和恢复演练 |
| `docs/` | 图解、离线教程、配置与测试指南，文档配图不进入小程序包 |
| `tests/`、`scripts/` | 测试、上传包检查、公开前检查和示例图生成 |

## 开发检查

准备 Python 3。Windows 如仅有 Python 启动器，可在 PowerShell 中先运行 `$env:TEST_PYTHON = py -3 -c "import sys; print(sys.executable)"`。

```sh
npm ci --ignore-scripts
npm ci --prefix server --ignore-scripts
npm test
npm run test:transport
npm run check:public
```

`npm test` 会先准备前端组件，再运行本地页面和单元测试。`test:transport` 使用回环网络。`check:public` 检查默认演示配置、测试样本、图片附加信息及常见敏感文件，适合在干净的待发布目录内运行。完整数据库回归见 [隔离测试](docs/TESTING.md)。

## 提交改动

在独立的开发副本中使用测试凭据。提交前检查暂存区，确保域名、应用标识、联系方式与密钥已还原为示例配置。请使用虚构数据描述问题，避免附上后台截图、请求头或未经处理的运行日志。

## 发布与许可

仓库保留原有 [MIT 许可证](LICENSE) 和 [来源说明](NOTICE.md)。协议页提供演示文案，正式运营前请替换运营主体、联系渠道、平台规则与隐私说明，并使用新的协议版本。请勿提交真实密钥、证书、用户资料、数据库导出、服务器配置副本或业务日志。
