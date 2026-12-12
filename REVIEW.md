# 代码审查报告（测试修改版 v1.1）

- **审查对象**：`Crack22/xunuo-lottery` — 服务器版 `server/server.js`（原 1920 行）为主，`cf/worker.js`（5063 行）抽查对比
- **审查方式**：逐段通读服务端代码 → 按「部署后会被谁打」排序风险 → 修 → 写测试 + 本地 DEMO 端到端跑一遍
- **结论**：架构是清醒的（事务开奖、种子承诺 + drand 信标、名单/规则哈希、审计流水），但有 **2 个 P0（可远程注入脚本）** 和 **6 个 P1（登录/限流/SSRF/密钥复用）**，上线前必须修。本版已全部修复并补了回归测试。

## 一、结论速览

| 编号 | 等级 | 位置 | 问题 | 本版状态 |
|---|---|---|---|---|
| S1 | P0 | `server/server.js` 模板内联 | 开奖页/参与页把 `JSON.stringify()` 结果直接塞进 `<script>`，帖子标题或用户名含 `</script>` 即可 XSS | ✅ 已修（`jsc()`） |
| S2 | P0 | `esc()` | 不转义单引号，而模板里存在 `onclick="voidWinner('${esc(name)}')"`、`body:JSON.stringify({host:'${esc(host)}'})` 这类单引号 JS 上下文 | ✅ 已修（`'` → `&#39;`） |
| C1 | P0 | `cf/worker.js:3149+` | 内联 JSON 的"转义"写成 `.replace(/</g, "\u003c")`——`"\u003c"` 在 JS 源码里就是 `<` 本身，**这是一次空替换**，CF 版同样可被 `</script>` 打穿 | ⚠️ 已记录，未改（本版只动服务器版） |
| S3 | P1 | `/login`、`/oauth/callback` | `Set-Cookie` 硬编码 `Secure`，`SITE=http://localhost` 时浏览器直接丢弃会话 → 本地/内网部署无法登录 | ✅ 已修（按 SITE 协议判断） |
| S4 | P1 | `signSession()` / `encrypt()` | 同一个 `SESSION_SECRET` 既派生 AES 密钥又当 HMAC 密钥用 | ✅ 已修（`sha256("lottery-enc:"+s)` / `"lottery-mac:"`，旧数据兼容解密） |
| S5 | P1 | `getSession()` | 会话签名用 `!==` 字符串比较，理论上可侧信道逐字节猜签名 | ✅ 已修（`timingSafeEqual` + 定长） |
| S6 | P1 | `verifyIdToken()` | 每次登录都去 `${ISSUER}/certs` 拉一遍公钥，登录高峰自己打自己 | ✅ 已修（10 分钟缓存，拉取失败回落旧公钥） |
| S7 | P1 | `pushExternal()` | Webhook 只校验 `/^https:\/\//`，可填 `https://127.0.0.1:8443` 让服务器去打内网 | ✅ 已修（`isSafeWebhook`） |
| S8 | P1 | `rateMap` | 限流 Map 每个来源 IP 一条记录、只增不删，长期运行缓慢泄漏内存 | ✅ 已修（每分钟清理 + `RATE_LIMIT` 可配） |
| S9 | P2 | `normalizeTiers()` | `String(t.pool_category||"")` 遇到 `null` 元素直接 TypeError，`[null]` 就能让开奖 500 | ✅ 已修（`t?.`） |
| S10 | P2 | `/api/pool` | 单次最多 500 件，但没有总量上限，可以无限灌库 | ✅ 已修（`POOL_MAX`，默认 1000 件/楼主） |
| S11 | P2 | `/api/claim` | 先 `COMMIT` 再 `decrypt()`：密钥错/数据坏时出现「已标记领取但拿不到奖品」 | ✅ 已修（先解密再提交） |
| S12 | P2 | `checkAutoDraws()` | 对 `claim_days>0` 的开奖每分钟全表扫两遍（提醒一遍、顺延一遍） | ✅ 已修（合并为一遍） |
| S13 | P3 | `buildParticipants()` | `opts.exclude` 若为字符串（旧配置）会 `.map is not a function` | ✅ 已修（兼容字符串/数组） |
| C2 | P1 | `cf/worker.js:71` | `cookie()` 同样硬编码 `Secure` | ⚠️ 已记录 |
| C3 | P1 | `cf/worker.js:94-113` | 每次登录拉 JWKS，且有重复的 `if (!jwk) throw` 死代码 | ⚠️ 已记录 |
| C4 | P2 | `cf/worker.js:876-890` | KV 没有原子条件写，开奖锁是"先 get 再 put"的尽力而为锁，并发下可同时通过 | ⚠️ 已记录 |
| C5 | P3 | `cf/worker.js:816` | `handleDraw` 先 `fetchTopic` 再校验楼主身份，白打一次论坛请求 | ⚠️ 已记录 |

## 二、P0 详解

### S1：内联 JSON 未转义，`</script>` 直接闭合

```js
// 原代码（/r/ 开奖页）
var winnerNames=${JSON.stringify(r.winners.map((w) => "@" + w.username))};
```

`JSON.stringify` 只处理 `"` 和 `\`，**不处理 `<`**。只要有人把论坛用户名改成 `</script><script>fetch('/api/save-prizes',{method:'POST',body:JSON.stringify({id:location.pathname.slice(3),prizes:['x']})})</script>`，楼主打开开奖页时这段就会以楼主身份执行——奖品字段可被清空/篡改。

修复：统一用 `jsc()`，把 `<` 转成 `\u003c`（JS 字符串里的合法转义，JSON 语义不变，但 HTML 解析器不会再遇到 `</script>`）：

```js
const jsc = (v) => JSON.stringify(v).replace(/</g, "\\u003c")
  .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
```

### S2：`esc()` 漏了单引号

```js
// 原代码
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, ...);
```

`escape` 出来的值被放进单引号包裹的 JS 字符串里：

```js
onclick="voidWinner('${esc(w.username)}')"
body:JSON.stringify({host:'${esc(row.host)}'})
```

用户名 `x');fetch('/api/void-winner',{...});('` 即可逃逸。修复：`esc` 补上 `'`（`&#39;`）。

### C1：CF 版的"转义"是空操作

```js
${JSON.stringify(...).replace(/</g, "\u003c")}   // ← JavaScript 源码里 "\u003c" === "<"
```

`"\u003c"` 在源码解析阶段就变成了 `<`，所以 `replace(/</g, "\u003c")` 等于什么都没做，和内联裸 `JSON.stringify` 一样。要写成 `"\\u003c"`。这是最容易"看起来修了"的坑，已在报告里单独列出。

## 三、P1 详解（登录链路）

- **S3 会话永远发不出去**：服务端 `Set-Cookie` 写死 `Secure`，而文档里的本地调试地址是 `http://localhost:3000`。Chrome 对 http 页面上的 `Secure` Cookie 一律拒收，表现为"点了登录、跳回来还是未登录"。现改为 `SECURE_COOKIE = /^https:/i.test(SITE)`，`cookieAttrs()` 统一发 Cookie。
- **S4 密钥复用**：`encrypt()` 用 `SESSION_SECRET` 直接当 AES key，`signSession()` 用同一个值当 HMAC key。域分离后（`sha256(label + ":" + secret)`），即使将来某一侧算法要换，也不会牵连另一侧。旧密文用 `KEY_LEGACY` 仍可解密，不需要重新录入奖品。
- **S6 JWKS 每次登录都拉**：`verifyIdToken` 里 `await fetch(`${ISSUER}/certs`)` 无缓存。加 10 分钟缓存 + 失败回落，授权站抖动时登录不会整体雪崩。
- **S7 SSRF**：`/api/settings` 的 webhook 只要求 `https://` 前缀。修复后拒绝 `localhost/127./10./172.16-31./192.168./169.254./::1/*.internal/*.local`，并让 `pushExternal` 二次校验（历史配置里存过内网地址也不会被使用）。
- **S8 限流泄漏**：`rateMap` 永不清理。改成"每分钟清理过期窗口"，并用 `RATE_LIMIT` 环境变量放开阈值；429 响应带 `Retry-After: 60`。

## 四、本次改动清单（服务器版）

| 文件 | 改动 |
|---|---|
| `server/server.js` | 新增 `APP_ENV`/`TEST_BUILD`/`DEMO`/`SECURE_COOKIE`/`TRUST_PROXY`/`RATE_LIMIT`/`POOL_MAX`；`esc` 补单引号；`jsc()`；密钥域分离（兼容旧密文）；`timingSafeEqual`；JWKS 缓存；`isSafeWebhook`；限流清理；`cookieAttrs/sessionCookie`；`normalizeTiers/null` 容错；奖品池总量上限；`/api/claim` 先解密后提交；`checkAutoDraws` 单次扫描；`buildParticipants` 兼容字符串 exclude；`/health` 返回 env/uptime；安全响应头；DEMO 数据源与免 OIDC 登录；测试用 `LOTTERY_NO_LISTEN` + 导出纯函数；`SIGINT/SIGTERM` 优雅退出；端口占用的可读报错 |
| `tests/core.test.mjs` | 新增 15 项回归测试（洗牌可复现/跨版本向量/分布、esc/jsc、参数归一化、SSRF、会话篡改、名单抽取） |
| `server/package.json` | `npm test` → `node ../tests/core.test.mjs` |
| `README.md` / `server/README.md` | 增加"测试修改版"说明、环境变量表、DEMO 模式、测试命令 |
| `CHANGELOG.md` | v1.1 条目 |

## 五、已知限制（本版没动）

1. **CF 版未同步修复**：`cf/worker.js` 的 C1（空转义）、C2（Secure）、C3（JWKS）、C4（KV 锁）仍是原样。若也要上 Workers，建议按本报告逐条改，改动点都在单文件里。
2. **没有 CSRF token**：目前靠 `SameSite=Lax`（跨站 POST 不带 Cookie）挡，同站子域（`a.example.com` 伪造到 `lottery.example.com`）仍属信任边界内。真要上生产，建议加双提交 Cookie 或 `Origin` 白名单。
3. **限流粒度是"每 IP 每分钟"**，没有按接口区分；登录接口理论上可被慢速撞库，建议前置 Nginx `limit_req`。
4. **SQLite 单机**：开奖事务本身没问题，但多实例部署需要把 `BEGIN IMMEDIATE` 换成外部锁（或只跑单实例）。
5. **DEMO 数据是合成的**：`DEMO=1` 时名单来自 `demoTopic()`，只用于演示/录屏，不能当真实开奖证据。

## 六、怎么验证

```bash
cd server
SESSION_SECRET=至少16位随机串 SITE=http://localhost:3000 DEMO=1 node server.js
# 浏览器打开 http://localhost:3000 → 点「用论坛账号登录」直接进演示会话
# 首页填帖子 ID 1234 开奖 → 开奖页 → 填奖品 → 验证页/公平验证
npm test   # 15 项回归
```

基线的公平性测试（`tests/verify.test.mjs`，独立实现洗牌复算 + 跨版本向量 `[8,1,7,6,9,5,10,2,4,3]`）保持原样通过，说明本版改动没有碰抽奖核心算法。
