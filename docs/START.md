# 从第一张商品卡片读懂开源集市

第一次打开这个项目，先给自己一个小目标。让首页出现“火焰精灵”，改掉搜索框里的提示，再找出点图片为什么会打开这件商品。只需要小程序目录和模拟器。

[返回项目首页](../README.md) · [按 16 张界面图找代码](SCREENS.md) · [查看完整部署步骤](../deploy/README.md)

<a id="run"></a>

## 第一步　把首页跑起来

**准备。** 在电脑上安装 Node.js 24（含 npm）和微信开发者工具。将源码解压到一个新目录。用编辑器打开整个 `mini-market` 文件夹，确认能同时看到 [app.json](../app.json)、[package.json](../package.json) 和 [project.config.json](../project.config.json)。这一层叫“项目根目录”。

**打开终端。** Windows 可以在这个文件夹的地址栏输入 `cmd` 再按回车。先运行 `node -v` 和 `npm -v`，都显示版本号后，再在同一个窗口逐条执行下方命令。首次安装通常需要联网下载依赖。

```sh
npm ci --ignore-scripts
npm run package:prepare
```

第一条命令按清单安装组件。第二条命令将小程序需要的组件整理到 `miniprogram_npm/` 和各分包。等命令结束，检查输出里的 `unusedDeclarations` 是否为 `[]`。这一步会更新生成文件和部分配置，建议用单独的开发副本练习。

**导入。** 在微信开发者工具中选“导入项目”，选上面的根目录。保留项目自带的游客配置，若当前工具要求 AppID，可使用自己的测试项目。保持 [marketConfig.js](../utils/marketConfig.js) 里的 `mode: 'demo'`，点击编译。此时无需启动数据库或配置支付。

**验收。** 在一份全新的演示环境里，进入“逛逛”，应能看到“火焰精灵 · 限定闪卡”。点它进入商品详情，返回后选择“其他”，应能看到“幻想绘本 · 设定集”。这两步分别验证了页面跳转和分类筛选。

> 只想阅读代码？可以跳过安装，直接从下一节开始。下载完整仓库后，双击 `docs/tour.html` 也能离线看图和讲解。

<a id="files"></a>

## 第二步　看懂同名的几个文件

在 [首页目录](../pages/home/) 里找到 `index` 开头的文件。它们共同组成“逛逛”页面。换到其他页面时，也可以按下面的方法找。

| 想改什么 | 打开哪个文件 | 搜索什么 |
| --- | --- | --- |
| 改标题、按钮和排列顺序 | [index.wxml](../pages/home/index.wxml) | `发现好物`、`good-card` |
| 改字号、颜色或间距 | [index.less](../pages/home/index.less) | `.good-title`、`.hero` |
| 看点击时发生了什么 | [index.js](../pages/home/index.js) | `openGood`、`chooseCategory` |
| 看页面配置和组件声明 | [index.json](../pages/home/index.json) | `usingComponents` |
| 看首页与底部导航顺序 | [app.json](../app.json) | `pages`、`tabBar` |
| 看底部按钮和图标 | [自定义导航](../custom-tab-bar/index.js) | `list` |

WXML 描述界面结构，JS 负责处理动作和数据，LESS 或 WXSS 负责外观，JSON 存放配置。部分页面会用 `include` 引入另一份模板。比如委托页的主要布局就在 [commissionHall.wxml](../utils/commissionHall.wxml) 里。

**第一次动手。** 在 [首页模板](../pages/home/index.wxml) 搜索 `搜一搜喜欢的怪物藏品`，只把这句话换成 `今天想找什么？`，保存并重新编译。看到新提示后点搜索框，仍应能进入搜索页。保留 `bindtap="openSearch"`，这样点击动作就没变。练习完成后可撤销改动。

**第二次动手。** 在 [首页样式](../pages/home/index.less) 找到 `.good-title`，把这一条规则里的 `font-size:27rpx` 改成 `font-size:30rpx`。保存后比较两张卡片。标题变大了，商品价格应保持原样。`rpx` 是随屏幕宽度换算的尺寸单位。

<a id="trace"></a>

## 第三步　跟着一张卡片读代码

先记住一个编号 `m001`。它标记的是虚构商品“火焰精灵”。用编辑器的文件内查找逐步追踪，每一步只读下表提到的位置。

| 顺序 | 在哪里找 | 发生了什么 |
| --- | --- | --- |
| 1 | [market.js](../utils/market.js) → `seedGoods` | 示例商品包含 `id`、`name`、`price` 和 `stock`，分别是编号、名称、价格和库存。 |
| 2 | [market.js](../utils/market.js) → `getStoredGoods`、`getGoods` | 有本地缓存时先读缓存，否则用示例列表。只展示在售且有库存的商品。 |
| 3 | [首页脚本](../pages/home/index.js) → `onShow` | 页面显示时取商品列表，用 `setData` 把当前分类的结果放到 `goods`。 |
| 4 | [首页模板](../pages/home/index.wxml) → `wx:for="{{goods}}"` | 对列表中的每一件商品生成卡片，`item` 代表正在画的那一件。 |
| 5 | [首页脚本](../pages/home/index.js) → `openGood` | 取出所点卡片的 `id`，打开 `/pages/goods/index?id=m001`。 |
| 6 | [详情脚本](../pages/goods/index.js) → `onLoad`、`loadData` | `options.id` 收到 `m001`，再用 `market.getCurrentGoods(this.id)` 找到该商品。 |

把模板里的关键属性单独拿出来看，下面这几行是简化示例。

```xml
<view wx:for="{{goods}}" wx:key="id"
      data-id="{{item.id}}" bindtap="openGood">
  <text>{{item.name}}</text>
</view>
```

`data-id` 在每张卡片上记住编号。`bindtap` 指定点击后调用的函数。打开 [首页脚本](../pages/home/index.js)，会看到 `e.currentTarget.dataset.id`，它读取的正是卡片带来的编号。

**试着预测。** 在首页选择“其他”时，为什么火焰精灵消失了，切回“全部”以后又出现了？

<details>
<summary>展开看答案</summary>

在本地模式下，`chooseCategory` 按当前分类筛选展示列表。商品本身还保存在本地，切换分类不会删除商品。搜索 `activeCategory` 就能找到筛选条件。

</details>

<a id="data"></a>

## 第四步　分清数据从哪里来

把 [utils/market.js](../utils/market.js) 翻到最后一行。切到服务端模式时，这个文件会把对外提供的功能交给 [serverMarket.js](../utils/serverMarket.js)。页面仍可以调用 `market.getGoods()`，背后取数据的方式已经改变。

| 比较项 | `demo` 本地演示 | `server` 连接自己的服务器 |
| --- | --- | --- |
| 商品来源 | 示例列表与当前模拟器缓存 | 服务端查询数据库，再把结果送回客户端 |
| 可练习 | 浏览、筛选、详情、本地消息和页面修改 | 跨账号消息、委托、后台查询等，需要各自配置 |
| 后台能看到本地练习吗 | 看不到，本地缓存与服务器分开 | 后台读取同一服务对应的数据库 |
| 支付 | 无真实收款 | 真实支付有独立配置和开关，默认关闭 |

**先理解接口。** 接口是程序约定的请求入口。`GET` 常用于读取，`POST` 常用于提交。以服务端商品列表为例，依次查找下面三处。

1. [客户端](../utils/serverMarket.js) 的 `refreshCatalog` 调用 `request(catalogPath())`。请求函数会在商品路径前加上 `/api`。
2. [服务端入口](../server/src/server.js) 找到 `GET` 对应的 `/api/goods`，把查询交给 [catalog.js](../server/src/catalog.js) 的 `catalog`。
3. [数据库结构](../server/schema.sql) 中，`goods` 表保存商品，`users` 表保存用户。表结构定义了允许保存哪些字段。后续变更在 [迁移目录](../server/migrations/) 里。

**继续追一笔普通商品订单。** 从 [商品详情](../pages/goods/index.js) 搜索 `buyNow`。通过资料和自购检查后，常规购买调用 `market.checkoutGood`。服务端模式下，[请求代码](../utils/serverMarket.js) 会发出 `POST /api/checkout`。[接口入口](../server/src/server.js) 通过 [trading.js](../server/src/trading.js) 引入 [orders.js](../server/src/orders.js) 的 `checkout`。它会重新核对价格、库存和交易条件，创建待支付订单并占用一件库存。

| 常规状态 | 页面显示 | 如何进入下一步 |
| --- | --- | --- |
| `PENDING_PAYMENT` | 待支付 | 付款成功后进入待发货 |
| `WAITING_DELIVERY` | 待发货 | 卖家确认发货 |
| `DELIVERED` | 待收货 | 买家确认收货或满足自动确认条件 |
| `COMPLETED` | 已完成 | 常规交易结束 |

创建订单时还没有完成付款。取消、投诉和退款会走其他路径，可继续读 [订单状态规则](../server/src/orderStateMachine.js)。改变按钮文字只会改界面，服务器仍会检查订单状态与操作角色。

<a id="help"></a>

## 遇到问题，先看这里

| 现象 | 优先检查 |
| --- | --- |
| 提示找不到 `npm` | 确认安装了 Node.js 和 npm。关闭旧终端，新开一个再运行 `npm -v`。Windows PowerShell 若限制脚本，可使用 `npm.cmd`。 |
| 找不到 `package.json` | 返回同时有 `app.json` 和 `package.json` 的项目根目录。不要在 `server/` 运行前端准备命令。 |
| 提示找不到 TDesign 组件 | 先看安装命令的第一条报错。安装成功后再运行 `npm run package:prepare`，完成后重新编译。 |
| 改了示例商品名却仍显示旧名字 | `getStoredGoods` 会优先读 `mini_market_goods`。换一个全新的演示环境验证。若要移除这个缓存键，先确认可以舍弃本地商品修改。 |
| “委托悬赏需要连接服务器” | 该功能依赖服务端，在本地演示模式下出现这条提示符合预期。 |
| 双击 `server/admin.html` 看不到订单 | 后台需要登录和接口。只看布局请看 [管理后台图解](SCREENS.md#overview)。要实际运行，请按部署说明建立独立测试服务。 |
| 想知道某次修改有没有改坏流程 | 先手动重试本节的首页操作，再看 [测试指南](TESTING.md)。 |

**下一步。** 看 [界面与源码对照](SCREENS.md)，或按需要阅读 [微信配置](WECHAT.md)、[空库部署](../deploy/README.md) 和 [安全说明](../SECURITY.md)。新手练习只用虚构资料，不要在小程序、示例文件、截图或提交记录中填写真实凭据。

