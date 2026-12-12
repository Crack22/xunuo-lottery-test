// 核心纯函数测试：直接 import 服务端模块，不起端口、不连外网
// 运行：node tests/core.test.mjs（或 npm test）
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.LOTTERY_NO_LISTEN = "1";
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), "lottery-test-")), "test.db");
process.env.SESSION_SECRET = "test-secret-not-for-production";

const m = await import("../server/server.js");
const { sha256, esc, jsc, seededShuffle, normalizeOpts, normalizeTiers, normalizeClaimDays,
  isSafeWebhook, signSession, buildParticipants } = m;

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("  ✓", name); };

// ---------- 哈希 & 洗牌 ----------
test("sha256 已知向量", () => {
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("同种子洗牌可复现", () => {
  const parts = Array.from({ length: 50 }, (_, i) => i + 1);
  assert.deepEqual(seededShuffle(parts, "test-seed"), seededShuffle(parts, "test-seed"));
  assert.equal(new Set(seededShuffle(parts, "test-seed")).size, 50);
});

test("跨版本测试向量（与 CF 版一致）", () => {
  const v = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "vector-a");
  assert.deepEqual(v, [8, 1, 7, 6, 9, 5, 10, 2, 4, 3]);
});

test("洗牌人数少/多都稳定", () => {
  for (const n of [0, 1, 2, 3, 100, 1000]) {
    const list = Array.from({ length: n }, (_, i) => i);
    const out = seededShuffle(list, "n" + n);
    assert.equal(out.length, n);
    assert.equal(new Set(out).size, n);
  }
});

test("首位分布大致均匀", () => {
  const wins = new Array(10).fill(0);
  for (let t = 0; t < 20000; t++) wins[seededShuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], "seed-" + t)[0]]++;
  const avg = 2000;
  assert.ok(wins.every((w) => w > avg * 0.8 && w < avg * 1.2), "分布偏差过大: " + wins.join(","));
});

// ---------- 输出转义 ----------
test("esc 转义单引号（防 onclick 注入）", () => {
  assert.equal(esc("a'b"), "a&#39;b");
  assert.equal(esc('<img src=x onerror="x">'), "&lt;img src=x onerror=&quot;x&quot;&gt;");
  assert.equal(esc(null), "");
});

test("jsc 不会让 </script> 闭合内联脚本", () => {
  const s = jsc({ t: "</script><script>alert(1)</script>" });
  assert.ok(!s.includes("</script>"), "仍包含闭合标签: " + s);
  assert.ok(s.includes("\\u003c/script>"));
  assert.deepEqual(JSON.parse(jsc({ a: 1, b: "</script>" })), { a: 1, b: "</script>" });
});

// ---------- 参数归一化 ----------
test("normalizeTiers 容忍 null 元素并封顶 10 档", () => {
  const tiers = normalizeTiers([null, undefined, { name: "一等奖", pool_category: "键盘", count: 500 }]);
  assert.equal(tiers.length, 1, "null/无名字的档位应被丢弃");
  assert.equal(tiers[0].count, 100, "单档人数应被 clamp 到 100");
  assert.equal(normalizeTiers(Array.from({ length: 30 }, (_, i) => ({ name: "t" + i, count: 1 }))).length, 10);
  assert.equal(normalizeTiers("nope"), null);
  assert.equal(normalizeTiers([{ name: "x", count: 0 }]), null, "全空档位返回 null");
});

test("normalizeOpts 数值钳制", () => {
  assert.equal(normalizeOpts({ min_len: -5 }).minLen, 0);
  assert.equal(normalizeOpts({ max_floor: 999999 }).maxFloor, 100000);
  assert.equal(normalizeOpts({ min_trust: 9 }).minTrust, 4);
  assert.deepEqual(normalizeOpts({ exclude: "a,b c" }).exclude, ["a", "b", "c"]);
  assert.equal(normalizeOpts({}).excludeOp, true, "默认排除楼主");
  assert.equal(normalizeOpts({ exclude_op: false }).excludeOp, false);
  assert.equal(normalizeClaimDays(2), 0, "非白名单天数应归零");
  assert.equal(normalizeClaimDays("7"), 7);
});

// ---------- Webhook 防 SSRF ----------
test("isSafeWebhook 拒绝内网/非 https", () => {
  for (const bad of ["http://example.com/hook", "https://127.0.0.1/x", "https://localhost:8443/x",
    "https://10.0.0.2/x", "https://192.168.1.1/x", "https://172.16.0.1/x", "https://169.254.169.254/latest",
    "https://foo.internal/x", "ftp://example.com/x", "not a url"]) {
    assert.equal(isSafeWebhook(bad), false, bad + " 不应被放行");
  }
  assert.equal(isSafeWebhook("https://hooks.example.com/lottery"), true);
  assert.equal(isSafeWebhook("https://172.32.0.1/x"), true, "172.32 不是私网段");
});

// ---------- 会话 ----------
test("会话签名可验证、篡改即失效", () => {
  const token = signSession("alice");
  const parts = token.split(".");
  assert.equal(parts.length, 2);
  const make = (cookie) => ({ headers: { cookie } });
  assert.deepEqual(m.getSession(make("session=" + token)), { username: "alice" });
  assert.equal(m.getSession(make("session=" + token + "x")), null, "尾部篡改应失败");
  assert.equal(m.getSession(make("session=" + parts[0] + ".AAAA")), null, "签名篡改应失败");
  assert.equal(m.getSession(make("session=" + "garbage")), null);
  assert.equal(m.getSession(make("")), null);
});

// ---------- 参与者抽取 ----------
const posts = [
  { post_number: 1, username: "op", post_type: 1, cooked: "<p>开奖</p>" },
  { post_number: 2, username: "alice", post_type: 1, cooked: "<p>我要参加 猜 7</p>" },
  { post_number: 3, username: "alice", post_type: 1, cooked: "<p>再回一帖</p>" },
  { post_number: 4, username: "bob", post_type: 1, cooked: "<p>报名</p>" },
  { post_number: 5, username: "carol", post_type: 2, cooked: "<p>版主公告</p>" },
  { post_number: 6, username: "system", post_type: 1, cooked: "<p>x</p>" },
  { post_number: 7, username: "dave", post_type: 1, cooked: "<p>该帖子已被作者删除</p>" },
];
test("buildParticipants 去重、排除楼主/系统/非普通帖", () => {
  const list = buildParticipants(posts, "op", {});
  assert.deepEqual(list.map((x) => x.username), ["alice", "bob"]);
  assert.equal(list[0].floor, 2, "取该用户第一条有效楼层");
});

test("buildParticipants 关键词命中任意楼层", () => {
  const list = buildParticipants(posts, "op", { keyword: "猜" });
  assert.deepEqual(list.map((x) => x.username), ["alice"]);
});

test("buildParticipants 排除名单大小写不敏感", () => {
  const list = buildParticipants(posts, "op", { exclude: "ALICE" });
  assert.deepEqual(list.map((x) => x.username), ["bob"]);
});

test("buildParticipants 最短字数过滤", () => {
  const list = buildParticipants(posts, "op", { minLen: 3 });
  assert.deepEqual(list.map((x) => x.username), ["alice"], "「报名」只有两字，应被 minLen=3 过滤");
});

console.log(`\nall ${passed} tests passed`);
process.exit(0);
