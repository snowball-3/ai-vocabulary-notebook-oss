#!/usr/bin/env node
/**
 * 服务端多端同步 API 端到端验收（不依赖浏览器）。
 *
 * 用法：
 *   npm run build
 *   node scripts/test-sync-api.mjs [release/app]
 *
 * 行为：
 * - 用临时 VOCAB_DATA_DIR 启动 standalone server（随机端口 3912 + 随机密码）；
 * - 模拟两个客户端（A / B）跑完整场景：登录/鉴权、首次全量推送、
 *   同词异 id 合并（idMap）、LWW、墓碑删除、墓碑旧于新词时复活、
 *   事件去重与 wordId 重映射、SSE 广播、非法输入；
 * - 结束后杀进程、删临时数据目录。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.resolve(root, process.argv[2] || path.join("release", "app"));
const PORT = Number(process.env.TEST_SYNC_PORT || 3912);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = `sync-${crypto.randomBytes(12).toString("hex")}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vocab-sync-test-"));

let passed = 0;
let failed = 0;
function check(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}${detail ? `  (${detail})` : ""}`);
  }
}

if (!fs.existsSync(path.join(appDir, "server.js"))) {
  console.error(`找不到 ${path.join(appDir, "server.js")}，先 npm run build / npm run package`);
  process.exit(2);
}

const logPath = path.join(os.tmpdir(), `vocab-sync-server-${process.pid}.log`);
const logFd = fs.openSync(logPath, "w");
const server = spawn(process.execPath, ["server.js"], {
  cwd: appDir,
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(PORT),
    VOCAB_PASSWORD: PASSWORD,
    VOCAB_SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
    VOCAB_DATA_DIR: DATA_DIR,
    DEEPSEEK_API_KEY: "test-placeholder",
  },
  stdio: ["ignore", logFd, logFd],
});

async function waitForServer(timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (server.exitCode !== null) return false;
    try {
      const res = await fetch(`${BASE}/api/health/live`, { cache: "no-store" });
      if (res.ok) return true;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function stopServer() {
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
  if (server.exitCode === null) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 4000);
      server.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  try {
    fs.closeSync(logFd);
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function now(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function word(id, text, updatedAt, extra = {}) {
  return {
    id,
    word: text,
    normalizedWord: text.toLowerCase(),
    meaningCn: `${text} 的中文`,
    meaningEn: "",
    phoneticUs: "test",
    phoneticUk: "",
    partOfSpeech: "n",
    exampleEn: "",
    exampleCn: "",
    memoryTip: "",
    collocations: [],
    tags: ["test"],
    createdAt: updatedAt,
    updatedAt,
    nextReviewAt: updatedAt,
    reviewStage: 0,
    correctCount: 0,
    wrongCount: 0,
    uncertain: false,
    definitionSource: "dictionary",
    phoneticSource: "dictionary",
    ...extra,
  };
}

function event(id, wordId, text, reviewedAt) {
  return {
    id,
    wordId,
    word: text,
    grade: "known",
    reviewedAt,
    reviewStageBefore: 0,
    reviewStageAfter: 1,
    nextReviewAt: reviewedAt,
    intervalDays: 1,
    elapsedDays: 0,
    source: "review",
    scheduler: "fsrs",
  };
}

let cookie = "";

async function api(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}${pathname}`, { ...options, headers, cache: "no-store" });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // ignore
  }
  return { status: res.status, json, headers: res.headers, text };
}

async function main() {
  console.log(`[test] server: ${BASE}`);
  console.log(`[test] data dir: ${DATA_DIR}`);

  if (!(await waitForServer(30000))) {
    console.error(fs.readFileSync(logPath, "utf8").slice(-4000));
    throw new Error("server 未就绪");
  }

  // 1) 未登录：页面 302 / API 401
  const unauthPage = await fetch(`${BASE}/`, { redirect: "manual" });
  check("未登录页面 302", unauthPage.status === 302, `status=${unauthPage.status}`);
  const unauthState = await api("/api/sync/state?since=0");
  check("未登录 sync API 401", unauthState.status === 401, `status=${unauthState.status}`);

  // 2) 登录
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const setCookies =
    typeof login.headers.getSetCookie === "function" ? login.headers.getSetCookie() : [];
  const session = setCookies.map((line) => line.split(";")[0]).find((line) => line.startsWith("vocab_session="));
  check("登录成功且拿到 cookie", login.status === 200 && Boolean(session), `status=${login.status}`);
  cookie = session || "";

  // 3) 初始空状态
  // 不带 since = 请求全量；不带数据时才返回 unchanged=true
  const empty = await api("/api/sync/state");
  check("初始 state 200", empty.status === 200, `status=${empty.status}`);
  check("初始 revision=0 且全量", empty.json?.revision === 0 && empty.json?.unchanged === false, JSON.stringify(empty.json).slice(0, 120));
  check("初始 words 为空", Array.isArray(empty.json?.words) && empty.json.words.length === 0);

  // 4) 客户端 A 全量推送
  const t0 = now(-60000);
  const t1 = now(-50000);
  const pushA = await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({
      full: true,
      words: [word("id-a-settlement", "settlement", t0), word("id-a-envelope", "envelope", t1)],
      events: [event("evt-a-1", "id-a-settlement", "settlement", t1)],
      captureInbox: [],
      tombstones: [],
    }),
  });
  check("A 全量推送 200", pushA.status === 200, `status=${pushA.status}`);
  check("A 推送后 revision=1 且 changed", pushA.json?.revision === 1 && pushA.json?.changed === true);
  const revisionA = pushA.json?.revision ?? 0;

  const stateA = await api(`/api/sync/state?since=${revisionA - 1}`);
  check("拉取到 A 的 2 个词", stateA.json?.words?.length === 2, `len=${stateA.json?.words?.length}`);
  check("拉取到 A 的事件", stateA.json?.events?.length === 1);

  // 5) 相同数据幂等推送：不应产生新 revision
  const pushA2 = await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({
      words: [word("id-a-settlement", "settlement", t0), word("id-a-envelope", "envelope", t1)],
      events: [event("evt-a-1", "id-a-settlement", "settlement", t1)],
      tombstones: [],
    }),
  });
  check("幂等推送 changed=false 且 revision 不变", pushA2.json?.changed === false && pushA2.json?.revision === revisionA);

  // 6) 客户端 B 用不同的 id 推同一个词，且更新 → 服务端应合并为一条并返回 idMap
  const t2 = now(-10000);
  const pushB = await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({
      full: true,
      words: [
        word("id-b-settlement", "settlement", t2, { meaningCn: "B 端更新后的释义" }),
        word("id-b-dealership", "dealership", t2),
      ],
      events: [
        event("evt-b-1", "id-b-settlement", "settlement", t2),
        event("evt-b-2", "id-b-dealership", "dealership", t2),
      ],
      tombstones: [],
    }),
  });
  check("B 推送 200", pushB.status === 200, `status=${pushB.status}`);
  check("idMap 把 B 的 settlement 映射到 A 的 id", pushB.json?.idMap?.["id-b-settlement"] === "id-a-settlement", JSON.stringify(pushB.json?.idMap));
  const revisionB = pushB.json?.revision ?? 0;
  const stateB = await api(`/api/sync/state?since=${revisionB - 1}`);
  const settlement = stateB.json?.words?.find((item) => item.normalizedWord === "settlement");
  check("合并后 settlement 只有一条", stateB.json?.words?.filter((item) => item.normalizedWord === "settlement").length === 1);
  check("LWW：保留 B 的新释义", settlement?.meaningCn === "B 端更新后的释义", settlement?.meaningCn);
  check("canonical id 为 A 的 id", settlement?.id === "id-a-settlement", settlement?.id);
  check("B 的事件 wordId 被重映射", stateB.json?.events?.some((item) => item.id === "evt-b-1" && item.wordId === "id-a-settlement"));
  check("B 新增 dealership 事件", stateB.json?.events?.some((item) => item.id === "evt-b-2"));

  // 7) 墓碑删除
  const t3 = now(-5000);
  const del = await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({
      tombstones: [{ normalizedWord: "envelope", deletedAt: t3 }],
      full: false,
    }),
  });
  check("推送墓碑 200 且 changed", del.status === 200 && del.json?.changed === true, `status=${del.status}`);
  const afterDel = await api(`/api/sync/state?since=${del.json?.revision - 1}`);
  check("envelope 已被删除", !afterDel.json?.words?.some((item) => item.normalizedWord === "envelope"));
  check("墓碑存在", afterDel.json?.tombstones?.some((item) => item.normalizedWord === "envelope"));

  // 8) 旧词推送不能复活；新词可以复活
  const oldPush = await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({ words: [word("id-a-envelope", "envelope", now(-60000))] }),
  });
  const afterOld = await api(`/api/sync/state?since=${oldPush.json?.revision - 1}`);
  check("旧于墓碑的词不复活", !afterOld.json?.words?.some((item) => item.normalizedWord === "envelope"));
  const resurrect = await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({ words: [word("id-a-envelope", "envelope", now(1000))] }),
  });
  const afterRes = await api(`/api/sync/state?since=${resurrect.json?.revision - 1}`);
  check("新于墓碑的词可复活", afterRes.json?.words?.some((item) => item.normalizedWord === "envelope"));
  check("复活后墓碑被清理", !afterRes.json?.tombstones?.some((item) => item.normalizedWord === "envelope"));

  // 9) SSE：客户端订阅后，另一路 push 应收到 revision 事件
  const revisionBeforeSse = afterRes.json?.revision ?? 0;
  const sseController = new AbortController();
  const ssePromise = (async () => {
    const res = await fetch(`${BASE}/api/sync/events`, {
      headers: { cookie, accept: "text/event-stream" },
      signal: sseController.signal,
    });
    if (!res.ok || !res.body) return { ok: false };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const startedAt = Date.now();
    try {
      while (Date.now() - startedAt < 8000) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const match = buffer.match(/event: revision\ndata: (\{[^\n]+\})/);
        if (match) {
          sseController.abort();
          return { ok: true, payload: JSON.parse(match[1]) };
        }
      }
    } catch {
      // abort 后的异常
    }
    return { ok: false };
  })();

  await new Promise((r) => setTimeout(r, 500));
  await api("/api/sync/push", {
    method: "POST",
    body: JSON.stringify({ words: [word("id-a-sse", "serendipity", now(2000))] }),
  });
  const sseResult = await ssePromise;
  check("SSE 收到 revision 广播", sseResult.ok, JSON.stringify(sseResult));
  if (sseResult.ok) {
    check("SSE revision 大于旧值", sseResult.payload.revision > revisionBeforeSse, String(sseResult.payload.revision));
  }
  sseController.abort();

  // 10) 非法输入 & 大数组
  const bad = await api("/api/sync/push", { method: "POST", body: JSON.stringify({ words: [{ id: 1 }] }) });
  check("非法 words 400", bad.status === 400, `status=${bad.status}`);
  const badJson = await api("/api/sync/push", { method: "POST", body: "not-json" });
  check("非法 JSON 400", badJson.status === 400, `status=${badJson.status}`);

  // 11) 未登录 SSE 401（拿不到 200 流）
  const sseNoAuth = await fetch(`${BASE}/api/sync/events`, { redirect: "manual" });
  check("未登录 SSE 401", sseNoAuth.status === 401, `status=${sseNoAuth.status}`);

  console.log(`\n[test] 结果：PASS=${passed}  FAIL=${failed}`);
  if (failed > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`[test] 异常：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
  try {
    console.error(fs.readFileSync(logPath, "utf8").slice(-3000));
  } catch {
    // ignore
  }
} finally {
  await stopServer();
}
