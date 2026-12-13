#!/usr/bin/env node
/**
 * 本地验收 standalone 部署产物（在 Windows 上也能跑）：
 *   1) 检查 server.js / .next/static / public 是否存在；
 *   2) 扫描是否带 Windows 原生二进制（.node/.dll/.exe）；
 *   3) 以生产模式启动 `node server.js`（注入临时 VOCAB_PASSWORD），验证：
 *      health 200、/login 200、未登录 / 307→/login、错误密码 401、
 *      正确密码登录 Set-Cookie、带 cookie 访问 / 200；
 *   4) 自动杀掉进程。
 *
 * 用法：npm run verify:release
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.resolve(root, process.argv[2] || path.join("release", "app"));
const PORT = Number(process.env.VERIFY_PORT || 3911);
const BASE = `http://127.0.0.1:${PORT}`;
const VERIFY_PASSWORD = `verify-${crypto.randomBytes(12).toString("hex")}`;
const VERIFY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vocab-verify-data-"));

function fail(message) {
  console.error(`\n[verify] 失败：${message}\n`);
  process.exit(1);
}

if (!fs.existsSync(appDir)) fail(`产物目录不存在：${appDir}（先 npm run package）`);
for (const relative of ["server.js", path.join(".next", "static"), "public"]) {
  if (!fs.existsSync(path.join(appDir, relative))) {
    fail(`产物缺少 ${relative}`);
  }
}

// 扫描原生二进制 / Windows 路径
const nativeFiles = [];
const windowsPaths = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (/\.(node|dll|exe|pdb)$/i.test(entry.name)) nativeFiles.push(path.relative(appDir, full));
    if (/\.(js|mjs|cjs|json)$/i.test(entry.name) && entry.name !== "BUILD_INFO.json") {
      try {
        const text = fs.readFileSync(full, "utf8");
        const matches = text.match(/[A-Za-z]:\\\\[^\s"'`]+/g) || text.match(/[A-Za-z]:\\[^\s"'`]+/g);
        if (matches && matches.length > 0) {
          windowsPaths.push({ file: path.relative(appDir, full), sample: matches[0].slice(0, 80) });
        }
      } catch {
        // 二进制/编码问题跳过
      }
    }
  }
}
walk(appDir);

if (nativeFiles.length > 0) {
  fail(`产物含原生二进制（跨平台风险），前 5 个：\n${nativeFiles.slice(0, 5).join("\n")}`);
}
if (windowsPaths.length > 0) {
  console.warn(`[verify] 注意：${windowsPaths.length} 个文件含 Windows 绝对路径样例（通常是注释/映射，运行不影响）：`);
  for (const hit of windowsPaths.slice(0, 3)) {
    console.warn(`  - ${hit.file}: ${hit.sample}`);
  }
} else {
  console.log("[verify] 未发现 Windows 绝对路径");
}
console.log("[verify] 产物结构 OK，无原生二进制");

const logPath = path.join(root, "release", "verify-server.log");
const logFd = fs.openSync(logPath, "w");
const server = spawn(process.execPath, ["server.js"], {
  cwd: appDir,
  env: {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(PORT),
    HOSTNAME: "127.0.0.1",
    VOCAB_PASSWORD: VERIFY_PASSWORD,
    VOCAB_SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
    VOCAB_DATA_DIR: VERIFY_DATA_DIR,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY || "verify-placeholder",
  },
  stdio: ["ignore", logFd, logFd],
});

async function stopAndWait() {
  try {
    server.kill();
  } catch {
    // ignore
  }
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // ignore
    }
  }
  if (server.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 4000);
    server.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitForServer(timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (server.exitCode !== null) return null;
    try {
      const response = await fetch(`${BASE}/api/health/live`, { cache: "no-store" });
      if (response.ok) return response;
    } catch {
      // 尚未监听
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

function assertEqual(label, actual, expected) {
  if (actual !== expected) throw new Error(`${label}：实际 ${actual}，预期 ${expected}`);
  console.log(`[verify] ${label} → ${actual}`);
}

let exitCode = 0;
try {
  const health = await waitForServer(30000);
  if (!health) {
    try {
      console.error(fs.readFileSync(logPath, "utf8").slice(-4000));
    } catch {
      // ignore
    }
    fail("server.js 未能在 30s 内就绪（见 release/verify-server.log）");
  }
  const healthJson = await health.json();
  assertEqual("health ok", healthJson.ok, true);

  const loginPage = await fetch(`${BASE}/login`, { redirect: "manual", cache: "no-store" });
  assertEqual("/login", loginPage.status, 200);

  const home = await fetch(`${BASE}/`, { redirect: "manual", cache: "no-store" });
  assertEqual("未登录 /", home.status, 302);
  const location = home.headers.get("location") || "";
  if (!location.startsWith("/login?next=")) fail(`未登录 / 跳转位置异常：${location}`);
  console.log(`[verify] 未登录 / → ${location}`);

  const wrongLogin = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "definitely-wrong" }),
  });
  assertEqual("错误密码登录", wrongLogin.status, 401);

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: VERIFY_PASSWORD }),
  });
  assertEqual("正确密码登录", login.status, 200);
  const setCookies = typeof login.headers.getSetCookie === "function" ? login.headers.getSetCookie() : [];
  const sessionCookie = setCookies.map((line) => line.split(";")[0]).find((line) => line.startsWith("vocab_session="));
  if (!sessionCookie) fail("登录响应没有 Set-Cookie: vocab_session");
  if (!setCookies.some((line) => /HttpOnly/i.test(line))) fail("会话 cookie 缺少 HttpOnly");
  console.log("[verify] 登录 Set-Cookie 正常（HttpOnly）");

  const authedHome = await fetch(`${BASE}/`, {
    headers: { cookie: sessionCookie },
    redirect: "manual",
    cache: "no-store",
  });
  assertEqual("带 cookie /", authedHome.status, 200);

  const apiNoAuth = await fetch(`${BASE}/api/lookup-word`, { cache: "no-store" });
  assertEqual("未登录 API", apiNoAuth.status, 401);

  // 多端同步：未登录 401、登录后 state 200、空全量 push 200
  const syncNoAuth = await fetch(`${BASE}/api/sync/state`, { cache: "no-store" });
  assertEqual("未登录 sync API", syncNoAuth.status, 401);

  const syncAuthed = await fetch(`${BASE}/api/sync/state`, {
    headers: { cookie: sessionCookie },
    cache: "no-store",
  });
  assertEqual("登录后 sync state", syncAuthed.status, 200);
  const syncJson = await syncAuthed.json();
  assertEqual("sync 初始 revision", syncJson.revision, 0);
  if (!Array.isArray(syncJson.words)) fail("sync state 缺少 words 数组");

  const syncPush = await fetch(`${BASE}/api/sync/push`, {
    method: "POST",
    headers: { cookie: sessionCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ full: true, words: [], events: [], tombstones: [] }),
  });
  assertEqual("sync push 空全量", syncPush.status, 200);

  console.log(`
[verify] PASS
  产物可本地启动、登录/会话/鉴权/健康检查均正常。
  真实部署前请确认服务器 Node ≥ 20.9（推荐 22 LTS）。
`);
} catch (error) {
  console.error(`[verify] 异常：${error instanceof Error ? error.message : String(error)}`);
  exitCode = 1;
} finally {
  await stopAndWait();
  try {
    fs.closeSync(logFd);
    fs.rmSync(VERIFY_DATA_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
}
process.exitCode = exitCode;
