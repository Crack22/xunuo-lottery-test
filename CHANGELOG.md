# 更新日志

## 2026-12-12 · v1.1.0 测试修改版（安全审查后修复）

在 v1.0 基础上完成一轮完整代码审查（见 [REVIEW.md](REVIEW.md)），修复 2 个 P0、6 个 P1：

- **P0 修复**：`/r/`、`/join/` 等页面内联 JSON 未转义 `<`，标题/用户名含 `</script>` 可 XSS（改为 `jsc()`）；`esc()` 未转义单引号，可逃逸 `onclick` 内的 JS 字符串
- **登录链路**：Cookie 的 `Secure` 按 `SITE` 协议自动判断（http 部署不再登录失效）；会话 HMAC 与奖品加密密钥分离（旧密文兼容解密）；会话签名改定长比较；JWKS 加 10 分钟缓存
- **资源与安全**：限流 Map 增加过期清理并支持 `RATE_LIMIT`；Webhook 增加防 SSRF 校验（禁内网/本机）；奖品池加总量上限 `POOL_MAX`
- **健壮性**：`normalizeTiers` 容忍 `null`；`/api/claim` 先解密再提交；`checkAutoDraws` 全表扫描合并为一遍；`buildParticipants` 兼容字符串形式的排除名单
- **测试版能力**：`APP_ENV` 非 `prod` 时页面顶部显示「测试版 TEST BUILD」横幅；`DEMO=1` 提供合成名单与免 OIDC 登录，可离线完整演示；新增强制导出纯函数供测试
- **工程化**：新增 `tests/core.test.mjs`（15 项回归）、`npm test`、`SIGINT/SIGTERM` 优雅退出、`/health` 返回环境/运行时长、安全响应头

## 2026-12-12
- 仓库分开 cf/（Cloudflare 版）与 server/（服务器版），方便 Fork 部署
- 服务器版可部署代码：Node.js + SQLite 零依赖，事务开奖/扣库存
- 开奖互斥锁、参与名单/规则哈希、drand 未来轮次承诺、降级明示
- OAuth 严格校验（kid 不匹配拒绝、alg/iat 检查）
- 注册天数严格模式、公平验证清单
- 模板市场、中奖海报、用户等级、留言墙、收藏、楼主公告等
