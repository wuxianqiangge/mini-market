# 从空库部署

以下步骤适用于新的 Linux 主机和空数据库，参考环境为 Ubuntu 24.04、Node.js 24、PostgreSQL 16、Nginx、systemd、Python 3 和 Bash。需要 npm、OpenSSL、curl、gettext 的 `envsubst`、`flock` 和 PostgreSQL 客户端工具。已运行其他站点的主机应先检查目录、账号、端口和 Nginx 配置是否冲突。

接口和管理后台由同一个 Node.js 进程提供。默认在回环地址监听 3000 和 4000，分别由 Nginx 代理 `/api/` 和 `/manage/`。静态商品图由 Nginx 从独立目录读取。请保留数据库和两个 Node.js 端口的内网限制。

本仓库按新实例配置，示例服务名为 `mini-market`。请勿把示例配置直接覆盖到已有实例。迁移脚本由程序按依赖顺序加载。

## 1. 准备目录和依赖

把公开版解压到一个普通用户可写的构建目录。从项目根目录执行下列命令。服务端和前端共用 `shared/legalPolicy.js`，部署后端时必须带上 `shared/`。服务模板和恢复工具默认使用 `/opt/node24/bin/node`，请先在该位置准备受信任、由系统管理员维护的 Node.js 24。

```bash
export PATH=/opt/node24/bin:$PATH
/opt/node24/bin/node --version
npm ci --prefix server --omit=dev --ignore-scripts

sudo useradd --system --user-group --home-dir /var/lib/mini-market --shell /usr/sbin/nologin mini-market
sudo install -d -m 0755 /opt/mini-market /var/lib/mini-market
sudo cp -R server shared deploy /opt/mini-market/
sudo chown -R root:root /opt/mini-market
sudo chmod -R u+rwX,go+rX,go-w /opt/mini-market
sudo install -d -m 0750 -o root -g mini-market /etc/mini-market
sudo install -d -m 0750 -o root -g mini-market /var/lib/mini-market/monitor
sudo install -d -m 2750 -o mini-market -g www-data /var/lib/mini-market/images
cd /opt/mini-market
```

这里假定 Nginx 工作进程的组为 `www-data`。图片目录的 setgid 位让新文件继承该组。按实际 Nginx 用户组调整。不要将私有配置放在构建目录。运行中的服务账号应当只能读取代码和所需的密钥文件。

## 2. 创建账号和空库

使用两个不同的数据库账号。`shop_migrator` 拥有数据库，只在建表和升级时使用。`shop_runtime` 用于日常运行，迁移 SQL 会向这个固定角色授权。必须先创建角色，再执行迁移。

```bash
sudo -u postgres createuser --login --pwprompt shop_migrator
sudo -u postgres createuser --login --pwprompt shop_runtime
sudo -u postgres createdb --owner=shop_migrator --encoding=UTF8 mini_market
sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d mini_market \
  -c 'REVOKE CONNECT ON DATABASE mini_market FROM PUBLIC' \
  -c 'GRANT CONNECT ON DATABASE mini_market TO shop_runtime, shop_migrator'
```

分别为两个账号设置不同的随机密码。下面的 Bash 子进程使用标准 PostgreSQL 连接变量，结束后不保留迁移口令。请在空库上完整运行一次。

```bash
(
  set -e
  unset DATABASE_URL
  export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=shop_migrator PGDATABASE=mini_market
  read -r -s -p '迁移账号密码 ' PGPASSWORD
  echo
  export PGPASSWORD
  /opt/node24/bin/node server/src/migrate.js
  psql -X -v ON_ERROR_STOP=1 -f deploy/base-grants.sql
  psql -X -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_tables WHERE schemaname='public';"
)
```

本版空库在 PostgreSQL 16 上完成迁移后有 86 张 public 表。迁移程序负责加载 `schema.sql` 和所有迁移文件。请勿自行按文件名顺序执行。迁移中有需要单独执行的并发索引语句。旧库升级前需先备份并在副本里验证。

## 3. 配置服务

```bash
sudo install -o root -g root -m 0600 deploy/.env.example /etc/mini-market/server.env
sudoedit /etc/mini-market/server.env
```

- 将 `DATABASE_URL` 里的示例口令换成 `shop_runtime` 的密码。URL 保留字符需要百分号编码。建议使用随机十六进制口令，避免转义歧义。
- 将 `PUBLIC_BASE_URL` 换成自己的 HTTPS 域名，仅包含协议和主机名。不要填路径、端口或末尾斜杠。
- 分别运行一次 `openssl rand -hex 32`，为 `ADMIN_TOKEN` 和 `PHONE_ENCRYPTION_KEY` 生成不同的值。前者至少 48 个字符，后者必须是 64 位十六进制。请妥善保存，避免写入日志或提交到仓库。
- 先留空 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD_HASH`，稍后由交互脚本生成。微信凭据按 [微信服务配置](../docs/WECHAT.md) 填写。匿名商品列表和后台检查可先在缺少微信凭据的情况下进行。
- systemd 使用 `EnvironmentFile` 注入变量。直接运行 `npm start --prefix server` 不会自动加载模板。

## 4. 启动接口并建立管理员

```bash
sudo install -m 0644 deploy/mini-market-media.conf /etc/tmpfiles.d/
sudo systemd-tmpfiles --create /etc/tmpfiles.d/mini-market-media.conf
sudo install -m 0644 deploy/mini-market*.service deploy/mini-market*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mini-market.service
sudo python3 deploy/configure-admin-password.py
curl -fsS http://127.0.0.1:3000/health
curl -fsS http://127.0.0.1:3000/api/goods
```

管理员用户名为 3 至 32 位字母、数字、下划线或连字符。密码为 15 至 128 个字符。脚本向私有配置写入带盐 scrypt 摘要，在同目录保存受限备份并重启服务，已有登录会失效。正常情况下健康检查返回 `{"ok":true}`。启动失败时查看 `sudo journalctl -u mini-market -n 60`，分享诊断前请遮蔽敏感信息。

## 5. 接入 HTTPS 和网页后台

将申请好的证书链和私钥分别放在 `/etc/mini-market/tls/你的域名/fullchain.pem` 和同目录下的 `privkey.pem`。Nginx 主进程需要读取它们。模板在 Nginx 的 HTTP 配置上下文使用，以下命令假定该主机已加载 `/etc/nginx/conf.d/*.conf`。

```bash
read -r -p '域名（不含协议和路径） ' DOMAIN
export DOMAIN
sudo install -d -m 0755 /etc/nginx/mini-market-verification
envsubst '${DOMAIN}' < deploy/nginx-native.conf.template | sudo tee /etc/nginx/conf.d/mini-market.conf >/dev/null
sudoedit /etc/nginx/conf.d/mini-market.conf
sudo nginx -t && sudo systemctl reload nginx
curl -fsS "https://$DOMAIN/health"
```

只替换 `DOMAIN`，保留 Nginx 自身的 `$host` 等变量。管理入口为同一域名的 `/manage/`。默认仅允许回环来源。远程管理时，可在该 location 的 `deny all` 之前增加可信管理出口 IP 的 `allow` 规则。若前面还有代理，先核实 Nginx 收到的来源地址，避免所有请求都显示为回环地址。登录依赖 HTTPS、正确的 Origin 和同源 Cookie，不能直接双击 HTML 文件代替后台服务。

## 6. 定时任务与备份

先核对各个 `.timer` 和 `.service`。订单结算、图片处理、消息保留和日常维护会更新或清理数据。下列命令适用于已经完成规则检查的新部署。

```bash
sudo systemctl enable --now mini-market-{orders,images,chat-retention,maintenance,monitor}.timer
sudo systemctl list-timers 'mini-market-*'
```

数据库备份任务单独启用。确认磁盘有数据库大小外加 5 GiB 以上的可用空间，且本机 `postgres` 用户可以访问 `mini_market`。

```bash
sudo bash deploy/backup-db-native.sh
sudo systemctl enable --now mini-market-backup.timer
```

备份位于 `/var/backups/mini-market/`。数据库 dump、同时间戳的私有配置和验证标记组成一组，脚本按七天窗口轮转，最多保留 14 组并保留最近一组有效备份。**不包含商品图、支付密钥文件或 TLS 私钥**，这些内容需要另行备份。将敏感备份加密后在异地保留副本，切勿放入公开仓库。

`sudo bash deploy/restore-drill-native.sh --help` 可查看隔离恢复演练方法。演练使用独立数据库并保留结果，运行前核对磁盘空间和数据访问权限。可选的 PostgreSQL 与日志参数仅供参考，安装前按主机负载评估。未提供旧版 Docker 快速部署流程。

