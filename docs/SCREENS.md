<a id="top"></a>

# 看界面找源码

[返回项目首页](../README.md) · [第一次运行与改代码](START.md)

先选你熟悉的界面。每节都把按钮、请求和处理代码放在一起。点击文件名可在 GitHub 上定位到对应行。本地阅读时也可以在文件内搜索箭头后的文字。

配图由项目模板和虚构数据在本地重新渲染。手机图模拟小程序布局，后台图展示网页的主要区域。界面尺寸、演示条目和数字会与实际运行环境有所不同，不同页面的样例相互独立。

**小程序**　[逛逛](#home) · [委托悬赏](#bounty) · [消息](#message) · [我的](#my)

**管理后台**　[交易概览](#overview) · [提现审核](#withdrawals) · [全部订单](#orders) · [投诉处理](#complaints) · [风险审核](#risks) · [平台设置](#settings)  
[用户与限制](#users) · [商品管理](#products) · [积分流水](#ledger) · [积分对账](#audit) · [交易评价](#reviews) · [委托悬赏管理](#commissions)

<a id="home"></a>

## 小程序 01　逛逛

**点了商品，系统怎么知道选的是哪一件？**

先看中间的分类按钮，再看下面的两张卡片。选择“其他”会改变商品列表，点某一张卡片会带着它的编号进入详情。

<img src="guide/home.png" width="320" alt="逛逛界面示例">

想改卡片的文字排列，先找模板。想改点卡片后的去向，先找 `openGood`。只改示例商品名称，去 `seedGoods`。

- 布局　[首页 · index.wxml](../pages/home/index.wxml#L21) → `good-card`
- 交互　[首页 · index.js](../pages/home/index.js#L34) → `openGood(`
- 数据　[utils/market.js](../utils/market.js#L5) → `seedGoods`
- 详情　[pages/goods/index.js](../pages/goods/index.js#L11) → `onLoad(options)`

[返回目录](#top) · [下一页 · 委托悬赏](#bounty)

<a id="bounty"></a>

## 小程序 02　委托悬赏

**为什么打开委托页，却找不到列表代码？**

顶部“发布悬赏”进入填写页面。“全部、怪物、陪陪、其他”会筛选列表。点卡片进入委托详情，预算和有效时间帮助接单人判断是否合适。

<img src="guide/bounty.png" width="320" alt="委托悬赏界面示例">

这个底部页面和分包中的大厅共用模板与逻辑。`fetchMore` 请求下一批数据。默认演示模式没有委托接口，看到连接服务器的提示是正常的。

- 入口　[pages/bounty/index.wxml](../pages/bounty/index.wxml#L1) → `commissionHall.wxml`
- 布局　[utils/commissionHall.wxml](../utils/commissionHall.wxml#L9) → `bounty-list-card`
- 列表　[utils/commissionHall.js](../utils/commissionHall.js#L6) → `async fetchMore`
- 请求　[utils/commissions.js](../utils/commissions.js#L3) → `function call`
- 发布　[pages/commissions/publish.js](../pages/commissions/publish.js#L2) → `Page(`

[返回目录](#top) · [下一页 · 消息](#message)

<a id="message"></a>

## 小程序 03　消息

**订单通知和聊天为什么分成两栏？**

“订单通知”按交易展示进度，“聊天”按联系人展示最近一条消息。进入消息页后点“聊天”，再点示例卖家的那一行。

<img src="guide/message.png" width="320" alt="消息界面示例">

`panel` 决定显示哪一栏。演示模式从本机读取示例对话。连接服务后，通知和会话分别请求，真实的跨账号消息需要服务端支持。

- 切换栏目　[pages/message/index.js](../pages/message/index.js#L66) → `choosePanel(`
- 进入对话　[pages/message/index.js](../pages/message/index.js#L105) → `openChat(`
- 聊天页面　[pages/chat/index.js](../pages/chat/index.js#L6) → `onLoad(`
- 本地内容　[utils/market.js](../utils/market.js#L239) → `function getChats`
- 联网会话　[utils/serverMarket.js](../utils/serverMarket.js#L283) → `loadConversations:`

[返回目录](#top) · [下一页 · 我的](#my)

<a id="my"></a>

## 小程序 04　我的

**同一个人的待发货和待收货怎么分开？**

点“待发货”会按卖家身份看订单，点“待收货”会按买家身份看订单。上方“资料”进入资料设置，下方“收益中心”打开余额和提现页面。

<img src="guide/my.png" width="320" alt="我的界面示例">

跟着 `role=seller` 和 `role=buyer` 这两个参数找。下方服务菜单由 `settings` 数组提供，修改菜单名看 `label`，跳转目标看 `url`。

- 菜单　[pages/my/index.js](../pages/my/index.js#L5) → `settings:`
- 待发货　[pages/my/index.js](../pages/my/index.js#L25) → `openSellerOrders(`
- 待收货　[pages/my/index.js](../pages/my/index.js#L26) → `openReceiptOrders(`
- 资料　[pages/profile/setup.js](../pages/profile/setup.js#L72) → `submitProfile(`
- 订单　[pages/orders/index.js](../pages/orders/index.js#L37) → `onLoad(`

[返回目录](#top) · [下一页 · 交易概览](#overview)

### 后台从哪里开始读

部署时由服务提供 [登录页](../server/admin-login.html) 和 [管理工作台](../server/admin.html)。工作台的 12 个菜单共用一个 HTML 文件。先找 `data-section` 确认菜单，再找 `refreshSelected` 看调用了哪段代码。管理请求由 [server.js](../server/src/server.js) 的 `if (admin)` 分支处理。下面列的是后台内部路径，远程访问需要经过已配置的管理入口和登录验证。详细步骤见 [部署说明](../deploy/README.md)。

<a id="overview"></a>

## 后台 01　交易概览

**首页的数字从哪里来？**

先看全部订单，再看待发货和待收货。图中有 2 笔待发货、1 笔待收货，合计 3 笔进行中。

<img src="guide/overview.png" width="1080" alt="交易概览界面示例">

“进行中”是汇总项，已经包含待发货和待收货。不要把所有卡片相加。改栏目标题看 `loadOverview`，核对统计口径看 `overview`。

- 看页面　[server/admin.html](../server/admin.html#L625) → `function loadOverview(`
- 找请求　[server/src/server.js](../server/src/server.js#L139) → `'/overview'`
- 看处理　[server/src/workspace.js](../server/src/workspace.js#L9) → `function overview(`

[返回目录](#top) · [下一页 · 提现审核](#withdrawals)

<a id="withdrawals"></a>

## 后台 02　提现审核

**申请金额和实际到账金额为什么可能不同？**

上方选择新申请使用的付款通道。下方按日期和通道查看已到账的金额与笔数，继续向下是申请队列。

<img src="guide/withdrawals.png" width="1080" alt="提现审核界面示例">

读代码时把申请金额、手续费、实付款分开。列表由 `load` 加载，统计由 `loadPayoutStats` 加载。手工登记只记录处理结果，练习时不要操作真实付款。

- 看页面　[server/admin.html](../server/admin.html#L183) → `async function load()`
- 找请求　[server/src/server.js](../server/src/server.js#L177) → `'/withdrawals'`
- 看处理　[server/src/admin.js](../server/src/admin.js#L9) → `function withdrawalHistory(`

[返回目录](#top) · [下一页 · 全部订单](#orders)

<a id="orders"></a>

## 后台 03　全部订单

**一笔订单当前走到哪一步了？**

先按状态筛选，再从左到右核对商品、交易双方、金额与状态。订单日志用于追踪已经发生的操作。

<img src="guide/orders.png" width="1080" alt="全部订单界面示例">

搜索 `loadOrders`，会看到状态、页码、范围和搜索词被一起提交。前台“我的订单”按个人查看，这里由管理端按授权范围查询。

- 看页面　[server/admin.html](../server/admin.html#L299) → `function loadOrders(`
- 找请求　[server/src/server.js](../server/src/server.js#L173) → `'/orders'`
- 看处理　[server/src/admin.js](../server/src/admin.js#L42) → `function adminOrders(`

[返回目录](#top) · [下一页 · 投诉处理](#complaints)

<a id="complaints"></a>

## 后台 04　投诉处理

**为什么投诉页和订单页长得很像？**

切到投诉处理时，页面会自动筛选售后冻结中的订单。示意图里的空列表表示没有符合当前条件的记录。

<img src="guide/complaints.png" width="1080" alt="投诉处理界面示例">

两项菜单复用 `section-orders`。切换菜单时，`orderScope` 变为 `complaints`，状态筛选改为 `DISPUTED`。可以对照上一页查找两个条件。

- 看页面　[server/admin.html](../server/admin.html#L589) → `orderScope=selectedSection`
- 找请求　[server/src/server.js](../server/src/server.js#L173) → `'/orders'`
- 看处理　[server/src/admin.js](../server/src/admin.js#L42) → `function adminOrders(`

[返回目录](#top) · [下一页 · 风险审核](#risks)

<a id="risks"></a>

## 后台 05　风险审核

**风险提醒和用户投诉有什么区别？**

这里按审核状态展示需要人工核查的订单。投诉来自具体的售后流程，两者可能发生在同一笔订单上。

<img src="guide/risks.png" width="1080" alt="风险审核界面示例">

查看 `riskQueue` 如何生成待核查列表，再找同文件的 `reviewRisk`。解除风险限制不会自动撤销投诉。共享网络仅作为核查线索。

- 看页面　[server/admin.html](../server/admin.html#L394) → `function loadRisks(`
- 找请求　[server/src/server.js](../server/src/server.js#L160) → `'/risks'`
- 看处理　[server/src/risk.js](../server/src/risk.js#L39) → `function riskQueue(`

[返回目录](#top) · [下一页 · 平台设置](#settings)

<a id="settings"></a>

## 后台 06　平台设置

**改了期限，为什么以前的订单没有变化？**

先看“订单期限”区域。支付期限用分钟，退款等待与处理时限用小时，自动确认收货用天。其他规则在各自的设置分组中保存。

<img src="guide/settings.png" width="1080" alt="平台设置界面示例">

新订单会保存下单时的规则。读 `rules` 和 `saveRules`，再对照 `orders.js` 里的 `policy`。图中的数字是示例，练习时先阅读，别在正式后台保存。

- 看页面　[server/admin.html](../server/admin.html#L286) → `function displayRules(`
- 找请求　[server/src/server.js](../server/src/server.js#L171) → `'/rules'`
- 看处理　[server/src/rules.js](../server/src/rules.js#L6) → `function saveRules(`

[返回目录](#top) · [下一页 · 用户与限制](#users)

<a id="users"></a>

## 后台 07　用户与限制

**买家和卖家是否一定是不同的账号？**

同一账号可以既买又卖。按角色切换浏览视角，查交易和评分、资金摘要以及当前限制。

<img src="guide/users.png" width="1080" alt="用户与限制界面示例">

`loadOperations` 被多个列表共用。选择用户列表时，它把角色和搜索词传给 `adminUsers`。上架、交易和提现是不同的权限。

- 看页面　[server/admin.html](../server/admin.html#L485) → `function loadOperations(`
- 找请求　[server/src/server.js](../server/src/server.js#L161) → `'/users'`
- 看处理　[server/src/operations.js](../server/src/operations.js#L28) → `function adminUsers(`

[返回目录](#top) · [下一页 · 商品管理](#products)

<a id="products"></a>

## 后台 08　商品管理

**为什么商品下架后，已有订单仍在？**

查询商品名并核对在售状态和剩余库存。商品管理处理的是当前是否允许继续销售。

<img src="guide/products.png" width="1080" alt="商品管理界面示例">

读 `adminGoods` 看列表，读 `adminUnshelf` 看下架处理。下架影响后续销售，已有交易仍按各自的订单状态处理。

- 看页面　[server/admin.html](../server/admin.html#L485) → `function loadOperations(`
- 找请求　[server/src/server.js](../server/src/server.js#L162) → `'/goods'`
- 看处理　[server/src/operations.js](../server/src/operations.js#L64) → `function adminGoods(`

[返回目录](#top) · [下一页 · 积分流水](#ledger)

<a id="ledger"></a>

## 后台 09　积分流水

**如何追踪一次积分变化？**

按完整用户编号或相关业务编号查找，逐条看发生顺序、原因和增减额。图中同一笔示例业务先抵扣 16，再退回 16，净变化为 0。

<img src="guide/ledger.png" width="1080" alt="积分流水界面示例">

流水记录每一次变动。若只看当前余额，就看不出这两次变化。图中的字母编号用于讲解，实际查询要使用测试服务生成的完整编号。

- 看页面　[server/admin.html](../server/admin.html#L485) → `function loadOperations(`
- 找请求　[server/src/server.js](../server/src/server.js#L163) → `'/ledger'`
- 看处理　[server/src/operations.js](../server/src/operations.js#L49) → `function adminLedger(`

[返回目录](#top) · [下一页 · 积分对账](#audit)

<a id="audit"></a>

## 后台 10　积分对账

**流水查得到，为什么还要做对账？**

流水回答“发生过什么”，对账核查账户余额、交易流水和付款来源是否一致。先看检查是否完成，再读每一类异常数量。

<img src="guide/audit.png" width="1080" alt="积分对账界面示例">

未完成检查时，空白结果不能当作通过。`integrityReport` 把工作交给 `accountingChecks.js`。图里全为 0 只是教学示例。

- 看页面　[server/admin.html](../server/admin.html#L285) → `el('integrity').onclick=async`
- 找请求　[server/src/server.js](../server/src/server.js#L185) → `'/integrity'`
- 看处理　[server/src/integrity.js](../server/src/integrity.js#L74) → `const integrityReport=`

[返回目录](#top) · [下一页 · 交易评价](#reviews)

<a id="reviews"></a>

## 后台 11　交易评价

**隐藏评价文字会不会一起删掉分数？**

先区分“收到的评价”和“发出的评价”。再看同一行右侧的“隐藏正文”和“评分有效”，它们控制两个独立的状态。

<img src="guide/reviews.png" width="1080" alt="交易评价界面示例">

`adminReviews` 加载审核列表，`moderateReview` 处理审核结果。隐藏违规文字时可以保留有效评分，低分本身不能作为隐藏理由。

- 看页面　[server/admin.html](../server/admin.html#L575) → `function loadReviews(`
- 找请求　[server/src/server.js](../server/src/server.js#L124) → `'/reviews'`
- 看处理　[server/src/reviews.js](../server/src/reviews.js#L64) → `function adminReviews(`

[返回目录](#top) · [下一页 · 委托悬赏管理](#commissions)

<a id="commissions"></a>

## 后台 12　委托悬赏管理

**平台设置与手机上的悬赏列表如何对应？**

上半部分设置每人有效委托上限和最长发布时长，下半部分按类型、业务状态与审核状态筛选。对照手机端的火焰精灵委托看。

<img src="guide/commissions.png" width="1080" alt="委托悬赏管理界面示例">

`loadCommissionSettings` 管理发布限制，`loadCommissionRows` 加载列表。委托和交易订单各有状态，委托下架不会自动撤销已创建的订单。

- 看页面　[server/admin.html](../server/admin.html#L758) → `function loadCommissionRows(`
- 找请求　[server/src/server.js](../server/src/server.js#L116) → `'/commissions'`
- 看处理　[server/src/commissions.js](../server/src/commissions.js#L84) → `async function list(`

[返回目录](#top) · [再看一笔订单的流程](START.md#data)
