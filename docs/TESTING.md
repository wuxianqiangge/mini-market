# 测试与发布前检查

## 日常检查

使用 Node.js 24、npm 和 Python 3。从根目录按 [README](../README.md) 安装两套依赖。可用 `TEST_PYTHON` 指定 Python 可执行文件的完整路径。

| 命令 | 检查内容 |
| --- | --- |
| `npm run package:prepare` | 生成 TDesign 组件、检查 WXML 表达式、分包依赖和源文件大小 |
| `npm test` | 自动准备组件，再执行页面、业务规则、接口辅助逻辑与备份工具的本地测试 |
| `npm run test:transport` | 本地 WebSocket 的认证、推送、断线与连接限制 |
| `npm run check:public` | 提醒检查本地配置文件、凭据、AppID、服务器地址与支付开关 |

打包报告写入 `deploy/artifacts/wechat-package-audit.json`，最终尺寸以开发者工具的编译结果为准。检查脚本跳过依赖目录和 Git 历史，不能代替人工审查。测试使用 tests/offline-identity.cjs 生成不可拨通的示例号码及虚拟商户标识。请勿在测试或示例中使用真实账号。公开前还应检查图片、文档、提交记录以及将要发布的实际文件清单。

## 完整集成测试

只在可丢弃的 PostgreSQL 16 实例中执行。测试会写入和删除模拟数据，部分用例需要设置复制角色等高权限。使用与生产完全隔离的临时实例，不要为业务账号授予这些权限。临时实例中不要载入真实的微信凭据、生产连接或支付配置。

1. 创建 `shop_runtime` 角色和名称严格为 `mini_market_integration_test` 的空库。迁移角色需拥有这个测试库。可参考 [部署说明](../deploy/README.md) 第 2 节，将所有库名改成这个隔离库名。
2. 用迁移角色运行 `node server/src/migrate.js`，再以同一角色执行 `deploy/base-grants.sql`。使用普通应用账号验证 API 的步骤与部署文档一致。
3. 将测试专用管理员的 PostgreSQL 连接串通过环境变量 `DATABASE_URL` 注入测试进程。使用直接连接，路径只能是上述隔离库名。请勿把连接串写进代码、命令历史或版本控制。测试入口在导入业务模块之前校验库名。
4. 在项目根目录执行 `npm run test:integration`。该命令按文件启动独立进程，涵盖数据库、后台、订单、支付模拟、退款、委托、实时传输和图片编码。它已包含 `test:transport`，统计总数时无需重复累加。
5. 在新实例中重新运行测试时，重新创建空测试库。完成后关闭临时实例，按测试环境的管理方式清理临时资源。

若用 Bash 临时注入连接串，可使用以下命令。输入内容不会作为命令参数出现在终端历史中。

```bash
(
  read -r -s -p '隔离测试库连接串 ' DATABASE_URL
  echo
  export DATABASE_URL
  npm run test:integration
)
```

## 上线之前

真实微信登录、手机号授权、收款、退款、转账、真机界面和 HTTPS 反向代理需要单独验收。检查定时任务实际执行结果，准备数据库、图片和配置的独立恢复演练。测试日志中可能包含模拟账号或订单编号，公开问题报告时仅保留必要的脱敏内容。

