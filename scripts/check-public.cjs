// Local release check. Only file names and reasons are reported, never matched values.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const issues = new Set();
const fail = (f, reason) => issues.add(f + ' — ' + reason);
const read = f => fs.readFileSync(path.join(root, f));
const privateFile = /^(?:\.env(?:\..*)?|server\.env(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa).*|project\.private\.config\.json|\.npmrc|\.pgpass|\.netrc|\.envrc|.*\.(?:env|pem|cer|crt|key|p8|p12|pfx|ovpn|keystore|jks|kdbx|tar|rar|tgz|zip|7z|xz|gz|zst|backup|dump|log|sqlite3?|db|dmp|har|rdp|local|bak|old|trace|heapsnapshot|pcap))$/i;
function inspectPNG(f,b) {
  if(b.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')return fail(f,'PNG 格式异常');
  let i=8;
  while(i+12<=b.length) {
    const n=b.readUInt32BE(i), type=b.toString('ascii',i+4,i+8);
    if(!['IHDR','PLTE','tRNS','pHYs','IDAT','IEND','sRGB','gAMA','cHRM'].includes(type))
      fail(f,'图片含额外数据块，请核查文字、定位或作者字段');
    i+=n+12;
    if(type==='IEND' && i===b.length && n===0)return;
    if(type==='IEND')break;
  }
  fail(f,'PNG 文件不完整或有尾随数据');
}
function inspectText(f,b) {
  let s;
  try { s=new TextDecoder('utf-8',{fatal:true}).decode(b); }
  catch { return fail(f,'非 UTF-8 文件，请单独检查'); }
  if (s.includes('\0')) return fail(f,'疑似二进制数据');
  s=s.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g,'')
    .replace(/\\(?:x([\da-f]{2})|u([\da-f]{4}))/ig,(_,a,c)=>String.fromCharCode(parseInt(a||c,16)))
    .replace(/(?:%[\da-f]{2})+/ig,m=>{try{return decodeURIComponent(m);}catch{return m;}});
  if (/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|(?:ghp_[a-zA-Z0-9]{36}|AKIA[A-Z0-9]{16}|github_pat_[a-zA-Z0-9_]{60,}|sk-[A-Za-z0-9_-]{30,})/.test(s))
    fail(f,'疑似密钥或访问令牌');
  if (/^[ \t]*(?:export[ \t]+)?(?:WECHAT_APP_SECRET|WECHAT_PAY_API_V3_KEY|ADMIN_TOKEN|ADMIN_PASSWORD_HASH|PHONE_ENCRYPTION_KEY)[ \t]*=[ \t]*[^#\s]/m.test(s))
    fail(f,'非空凭据');
  if (f!=='deploy/.env.example' && /\b(?:postgres(?:ql)?|mysql|mongodb|redis|https?):\/\/[^/\s"'@]+:[^/\s"'@]+@/i.test(s))
    fail(f,'连接串包含凭据');
  if (/\bwx[a-f\d]{16}\b|\bgh_[a-z0-9]{10,}\b|[\u4e00-\u9fff]ICP备\d+号/i.test(s))fail(f,'应用、服务号或备案标识');
  if (/(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)|(?<!\d)\d{6}(?:19|20)\d{9}[\dXx](?!\d)|\b[A-Za-z\d._+-]+@[\w.-]+\.[A-Za-z]{2,}\b/.test(s))
    fail(f,'疑似手机号、证件号或邮箱');
  if (/[a-z]:[\\/]+(?:Users|Documents and Settings)[\\/]/i.test(s) ||
      /\/(?:Users|home)\/[^/\\\s"']{1,64}\//.test(s))fail(f,'个人目录路径');
  for (const [ip] of s.matchAll(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g)) {
    if (ip.split('.').every(x=>Number(x)<=255) && !/^(?:127\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|0\.0\.0\.0$)/.test(ip))fail(f,'请核对服务器地址');
  }
  if (/(?:[a-z0-9_-]{6,}:[a-z0-9_-]{10,}@[a-z0-9.-]+|(?:gho_|ghs_|ghu_|ghr_)[a-z0-9]{30,})/i.test(s) && f!=='deploy/.env.example')fail(f,'可能包含身份令牌');
  if (f.endsWith('.sql') && /^\s*(?:COPY .+ FROM stdin|INSERT INTO (?:public\.)?(?:users|sessions|orders|messages|withdrawals|ledger|wechat_payments)\b)/im.test(s))fail(f,'请人工检查业务数据写入语句');
  if (f==='deploy/.env.example') {
    const fields=Object.fromEntries(s.split(/\r?\n/).filter(v=>/^[A-Z0-9_]+=/.test(v)).map(v=>[v.split('=')[0],v.slice(v.indexOf('=')+1)]));
    for(const key of ['WECHAT_APP_ID','WECHAT_APP_SECRET','ADMIN_TOKEN','ADMIN_USERNAME','ADMIN_PASSWORD_HASH','PHONE_ENCRYPTION_KEY','WECHAT_PAY_MCH_ID','WECHAT_PAY_PRIVATE_KEY','WECHAT_PAY_API_V3_KEY','WECHAT_PAY_PUBLIC_KEY','WECHAT_PAY_PUBLIC_KEY_ID','WECHAT_PAY_CERT_SERIAL','COMMISSION_TEMPLATE_ID','WECHAT_PAY_TEST_USER_IDS'])
      if(fields[key]!=='')fail(f,'请留空 '+key);
    for(const key of ['WECHAT_PAY_ENABLED','WECHAT_PAY_TEST_ENABLED','WECHAT_PAYOUT_ENABLED','WECHAT_PAY_PRODUCT_CONFIRMED','WECHAT_PAYOUT_SCENE_CONFIRMED'])
      if(fields[key]!=='false')fail(f,'请关闭 '+key);
    const sample=['postgresql://shop_runtime:REPLACE_DB_PASSWORD','127.0.0.1:5432/mini_market'].join('@');
    if(fields.PUBLIC_BASE_URL!=='https://market.example.invalid'||fields.DATABASE_URL!==sample)fail(f,'请还原示例地址');
  }
}
function walk(dir) {
  for (const item of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
    const f=path.posix.join(dir,item.name);
    if (/\.(?:bundle|pcapng|csv|xlsx|tsv|ndjson|patch|diff|jks|pgdump|ppk|p7b|csr|sql\.xz|envrc|local\..*|map)$/i.test(item.name) || /^(?:\.git-credentials|\.netrc|\.pgpass|credentials\.json)$/i.test(item.name))fail(f,'请移出个人配置、导出文件或调试数据');
    if (item.isSymbolicLink()) {fail(f,'符号链接'); continue;}
    if (item.isDirectory()) {
      if (['node_modules','miniprogram_npm','.git'].includes(item.name))continue;
      if (['.ssh','.aws','.history','.vscode','.idea','.agents','.codex','.cursor','.superpowers','screenshots','uploads','secrets','backups','private'].includes(item.name))fail(f,'本地工具目录');
      if(f==='deploy/artifacts' && fs.readdirSync(path.join(root,f)).some(x=>!['test-tmp','wechat-package-audit.json'].includes(x)))fail(f,'包含部署产物');
      walk(f); continue;
    }
    if (!item.isFile() || (f!=='deploy/.env.example' && privateFile.test(item.name))) {fail(f,'本地配置、凭据或归档'); continue;}
    if(/\.(?:jpe?g|gif|webp|pdf|avif|woff2?|mp4|mov)$/i.test(f)){fail(f,'请人工检查新媒体或文档');continue;}
    const b=read(f);
    if (/\.png$/i.test(f))inspectPNG(f,b);
    else inspectText(f,b);
  }
}
walk('');
if(JSON.parse(read('project.config.json')).appid!=='touristappid')fail('project.config.json','请还原游客 AppID');
const client=read('utils/marketConfig.js').toString();
if(!/mode:\s*'demo'/.test(client)||!client.includes("baseUrl: 'https://market.example.invalid'"))fail('utils/marketConfig.js','请还原演示配置');
if(!/name:\s*'',\s*originalId:\s*'',\s*qrImage:\s*''/.test(read('utils/officialAccount.js').toString()))fail('utils/officialAccount.js','请清空服务号资料');
if(!/wechat:\s*'',\s*email:\s*''/.test(read('shared/legalPolicy.js').toString()))fail('shared/legalPolicy.js','请清空联络方式');
if(!fs.existsSync(path.join(root,'deploy/.env.example')))fail('deploy/.env.example','缺少示例模板');
if(issues.size) {console.error([...issues].join('\n')); process.exitCode=1;}
else console.log('常见敏感文件、联系方式、凭据、示例配置和 PNG 数据块检查通过。仍需人工检查新素材、依赖和 Git 历史。');

