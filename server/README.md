# 許諾抽奖 · 服务器版（可部署）

Node.js + SQLite，**零依赖**，不用装数据库、不用 npm install。

## 部署

要求 Node.js >= 22（自带 node:sqlite）。

```bash
cd server
SESSION_SECRET=换成至少16位随机字符串 \
SITE=https://lottery.example.com \
FORUM=https://forum.example.com \
ISSUER=https://connect.example.com \
CLIENT_ID=你的OAuth应用ID \
CLIENT_SECRET=你的OAuth应用密钥 \
PORT=3000 \
node server.js
```

反向代理（Nginx/Caddy）把域名指向 3000 端口即可；进程守护可用 systemd / pm2。

## 环境变量

| 变量 | 说明 |
|---|---|
| SESSION_SECRET | 必填，加密奖品与会话；丢失后已存奖品无法解密，不要更换 |
| SITE | 本站公网地址（OAuth 回调要用） |
| FORUM | Discourse 论坛地址 |
| ISSUER | OAuth/OIDC 授权站地址。**不用手填端点路径**：程序会读该地址的 `/.well-known/openid-configuration` 自动取授权/token/userinfo/JWKS 端点，换任何 Connect 实例都不必改代码。读不到时退回旧约定（`/oauth/authorize`），并在日志里告警 |
| CLIENT_ID / CLIENT_SECRET | 授权站里建的应用，回调填 `SITE/oauth/callback` |
| PORT | 监听端口，默认 3000 |
| DB_PATH | SQLite 文件路径，默认 lottery.db |
| APP_ENV | `test`​/`prod`，默认 test。非 prod 时页面顶部显示「🧪 测试版 TEST BUILD」横幅，第一时间提醒这不是正式站 |
| DEMO | `1` 开启演示模式：登录跳过 OIDC、参与名单用合成数据、不连 drand，纯离线可跑（**不能用于真实开奖**） |
| TRUST_PROXY | `1` 时从 `X-Forwarded-For`​/`X-Real-IP` 取真实 IP（放在反向代理后面时开） |
| RATE_LIMIT | 每 IP 每分钟请求上限，默认 120 |
| POOL_MAX | 每个楼主奖品池最多存多少件，默认 1000 |

## 测试版能力

- 页面顶部横幅：`APP_ENV` 不是 `prod` 时显示「🧪 测试版 TEST BUILD · 请勿用于正式开奖」
- 演示模式：`DEMO=1` 时访问 `/login` 直接发演示会话，开奖用 20 个合成用户，全程不连论坛/OIDC/drand，适合录屏、演示、CI
- 回归测试：`npm test`（洗牌可复现、跨版本向量、转义、参数归一化、防 SSRF、会话篡改、名单抽取，共 15+ 项）

```bash
cd server
SESSION_SECRET=test-only-secret-01234567 SITE=http://localhost:3000 \
  PORT=3000 DEMO=1 node server.js
# 打开 http://localhost:3000 → 登录 → 帖子填 1234 → 开奖 → 填奖品 → /verify 查看
```

## 与 Cloudflare 版的区别

- 数据在自己服务器的 SQLite 里，开奖/扣库存走**数据库事务**，并发不重复开奖、不重复发奖
- 审计流水表记录每次开奖与库存操作
- 抽奖核心算法与 Cloudflare 版共用（种子承诺 + drand 信标 + 名单/规则哈希），结果可独立复算
- 适合有服务器、想要数据完全自持的论坛；没服务器用根目录的 Cloudflare 版

## 联调记录（真实环境验证）

已在真实论坛与真实 OIDC 上完整跑通，非模拟：

| 环节 | 结果 |
|---|---|
| OIDC 登录 | 授权站 `/oauth2/auth` → 论坛登录 → 回调换 token → 站点会话 `@xunuo` |
| 开奖 | 真实帖子 23 楼 → 19 位有效参与者（自动排除楼主 4 条回帖与已删除楼层）→ 中奖 3 人 |
| 填奖品 | `POST /api/save-prizes` → `{"ok":true,"filled":3}`，奖品加密入库 |
| 领奖 | 中奖人会话可领取，第二次请求返回 `repeat:true` 且不重复写审计/推通知 |
| 越权拦截 | 非中奖人 → `你不是本次中奖人`；未登录 → `请先登录`；非楼主开奖 → `只有帖子作者本人能开奖` |
| 替补顺延 | 过期未领者被移除，`status=waiting` 的替补升为中奖人并标记 `promoted` |

联调中发现并修复的一个问题：`/api/claim` 原本在事务提交后**无条件**调用 `pushExternal`，中奖人刷新页面或重放请求会把「已领取」通知重复推送到 Webhook/TG。现改为只在首次领取时推送。


## 功能

论坛账号登录、手动开奖（仅楼主）、关键词过滤、奖品池（加密存储、事务扣减）、
中奖通知、公平验证信息公开、健康检查 `/health`。
