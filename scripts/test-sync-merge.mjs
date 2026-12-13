#!/usr/bin/env node
/**
 * 同步合并/存储纯函数测试（不依赖 Next 运行时）。
 *
 * 用法：node scripts/test-sync-merge.mjs
 * 说明：Node 22.18+/24 默认支持 TS type stripping；本脚本动态 import
 * lib/server/sync-merge.ts、lib/server/sync-store.ts（二者只含可擦除类型语法，
 * 且只 import type 的别名路径），在系统临时目录里验证存储，跑完自动清理。
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "vocab-sync-test-"));
const dataDir = join(tempRoot, "data");
mkdirSync(dataDir, { recursive: true });

// 必须在 import lib/server/sync-store.ts 之前设置（惰性路径解析）
process.env.VOCAB_DATA_DIR = dataDir;

const mergeModule = await import(
  new URL("../lib/server/sync-merge.ts", import.meta.url).href
);
const storeModule = await import(
  new URL("../lib/server/sync-store.ts", import.meta.url).href
);

const {
  SYNC_LIMITS,
  checkSyncStateLimits,
  mergeSyncPush,
  validateSyncPushRequest,
} = mergeModule;
const {
  SyncStoreError,
  __resetSyncStoreForTests,
  getSyncStorePath,
  readSyncState,
  updateSyncState,
} = storeModule;

let pass = 0;
const failures = [];

function assert(name, condition, detail) {
  if (condition) {
    pass += 1;
  } else {
    failures.push(`${name}${detail === undefined ? "" : ` => ${detail}`}`);
  }
}
function eq(name, actual, expected) {
  assert(name, actual === expected, `expected ${String(expected)}, got ${String(actual)}`);
}
function section(title) {
  console.log(`\n## ${title}`);
}

// ── fixtures ──
const T0 = "2026-11-01T00:00:00.000Z";
const T1 = "2026-11-02T00:00:00.000Z";
const T2 = "2026-11-03T00:00:00.000Z";
const T3 = "2026-11-04T00:00:00.000Z";

function makeWord(overrides = {}) {
  return {
    id: "w1",
    word: "abandon",
    normalizedWord: "abandon",
    partOfSpeech: "v.",
    phoneticUs: "əˈbændən",
    phoneticUk: null,
    phoneticSource: "ai",
    meaningCn: "放弃",
    meaningEn: "to give up",
    exampleEn: null,
    exampleCn: null,
    collocations: [],
    memoryTip: null,
    tags: [],
    sourceUrl: null,
    contextExcerpt: null,
    uncertain: false,
    definitionSource: "deepseek",
    audioSource: "browser_tts",
    reviewStage: 0,
    nextReviewAt: T0,
    lastReviewedAt: null,
    correctCount: 0,
    wrongCount: 0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function makeEvent(overrides = {}) {
  return {
    id: "e1",
    wordId: "w1",
    word: "abandon",
    grade: "known",
    reviewedAt: T1,
    reviewStageBefore: 0,
    reviewStageAfter: 1,
    nextReviewAt: T1,
    intervalDays: 1,
    elapsedDays: 0,
    source: "review",
    scheduler: "fsrs",
    ...overrides,
  };
}

function makeCapture(overrides = {}) {
  return {
    id: "c1",
    text: "abandon",
    normalizedWord: "abandon",
    sourceUrl: null,
    contextExcerpt: null,
    status: "pending",
    attempts: 0,
    lastError: null,
    wordId: "w1",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function makeState(overrides = {}) {
  return {
    revision: 0,
    updatedAt: T0,
    words: [],
    events: [],
    captureInbox: [],
    tombstones: [],
    ...overrides,
  };
}

function tomb(normalizedWord, deletedAt) {
  return { normalizedWord, deletedAt };
}

// ─────────────────────────────────────────────────────────────
section("1. 新增 / 幂等 / LWW");
{
  const initial = makeState();
  const added = mergeSyncPush(initial, { words: [makeWord()] });
  eq("新增词：数量 1", added.words.length, 1);
  eq("新增词：changed=true", added.changed, true);
  eq("新增词：idMap 为空", Object.keys(added.idMap).length, 0);

  const state1 = makeState({ words: added.words, revision: 1 });
  const same = mergeSyncPush(state1, { words: [makeWord()] });
  eq("同内容重复推送：changed=false", same.changed, false);
  eq("同内容重复推送：词数不变", same.words.length, 1);

  const newerClient = mergeSyncPush(state1, {
    words: [makeWord({ meaningCn: "放弃（新）", updatedAt: T1 })],
  });
  eq("客户端 updatedAt 更新：changed=true", newerClient.changed, true);
  eq("客户端 updatedAt 更新：内容采用客户端", newerClient.words[0].meaningCn, "放弃（新）");

  const serverNewer = makeState({
    revision: 1,
    words: [makeWord({ meaningCn: "服务端更新", updatedAt: T2 })],
  });
  const olderClient = mergeSyncPush(serverNewer, {
    words: [makeWord({ meaningCn: "客户端旧数据", updatedAt: T1 })],
  });
  eq("服务端更新时旧客户端不覆盖：changed=false", olderClient.changed, false);
  eq("服务端更新时旧客户端不覆盖：内容保留", olderClient.words[0].meaningCn, "服务端更新");
}

// ─────────────────────────────────────────────────────────────
section("2. normalizedWord 大小写/空白归一");
{
  const result = mergeSyncPush(makeState(), {
    words: [makeWord({ word: "Abandon", normalizedWord: "  ABANDON " })],
  });
  eq("normalizedWord trim+lower 后合并", result.words.length, 1);
  eq("键统一为小写", result.words[0].normalizedWord, "abandon");
}

// ─────────────────────────────────────────────────────────────
section("3. 同词不同 id：canonical id + idMap");
{
  const serverState = makeState({
    revision: 3,
    words: [makeWord({ id: "srv-1", meaningCn: "服务端旧", updatedAt: T1 })],
  });

  const newer = mergeSyncPush(serverState, {
    words: [makeWord({ id: "cli-1", meaningCn: "客户端新", updatedAt: T2 })],
  });
  eq("同词不同 id：服务端只保留 1 条", newer.words.length, 1);
  eq("canonical id 取服务端已有 id", newer.words[0].id, "srv-1");
  eq("idMap 映射本地 id → canonical", newer.idMap["cli-1"], "srv-1");
  eq("较新内容被采用", newer.words[0].meaningCn, "客户端新");
  eq("changed=true", newer.changed, true);

  const older = mergeSyncPush(serverState, {
    words: [makeWord({ id: "cli-2", meaningCn: "客户端更旧", updatedAt: T0 })],
  });
  eq("旧内容：idMap 仍返回", older.idMap["cli-2"], "srv-1");
  eq("旧内容：服务端内容不变", older.words[0].meaningCn, "服务端旧");
  eq("旧内容：changed=false（服务端数据无变化）", older.changed, false);

  const duplicates = mergeSyncPush(makeState(), {
    words: [
      makeWord({ id: "dup-a", meaningCn: "A", updatedAt: T1 }),
      makeWord({ id: "dup-b", meaningCn: "B", updatedAt: T2 }),
    ],
  });
  eq("请求内同词去重：只留 1 条", duplicates.words.length, 1);
  eq("请求内同词：canonical 取先处理的 id", duplicates.words[0].id, "dup-a");
  eq("请求内同词：后到 id 进入 idMap", duplicates.idMap["dup-b"], "dup-a");
  eq("请求内同词：新内容合并到 canonical", duplicates.words[0].meaningCn, "B");
}

// ─────────────────────────────────────────────────────────────
section("4. 改名：同一 id 出现在不同 normalizedWord");
{
  const serverState = makeState({
    words: [makeWord({ id: "w1", word: "abandon", normalizedWord: "abandon" })],
  });
  const renamed = mergeSyncPush(serverState, {
    words: [
      makeWord({
        id: "w1",
        word: "quit",
        normalizedWord: "quit",
        meaningCn: "放弃；退出",
        updatedAt: T1,
      }),
    ],
  });
  eq("改名后只剩新词", renamed.words.length, 1);
  eq("改名后 normalizedWord=quit", renamed.words[0].normalizedWord, "quit");
  eq("改名不产生 idMap", Object.keys(renamed.idMap).length, 0);
  eq("改名 changed=true", renamed.changed, true);
}

// ─────────────────────────────────────────────────────────────
section("5. 墓碑：删除 / 落后回滚 / 复活");
{
  const withWord = makeState({
    words: [makeWord({ id: "w1", updatedAt: T1 })],
  });
  const deleted = mergeSyncPush(withWord, { tombstones: [tomb("abandon", T2)] });
  eq("墓碑新于词：词被删除", deleted.words.length, 0);
  eq("墓碑被保留", deleted.tombstones.length, 1);
  eq("删除 changed=true", deleted.changed, true);

  const wordNewer = makeState({
    words: [makeWord({ id: "w1", updatedAt: T2 })],
  });
  const staleTombstone = mergeSyncPush(wordNewer, {
    tombstones: [tomb("abandon", T1)],
  });
  eq("墓碑旧于词：词保留", staleTombstone.words.length, 1);
  eq("墓碑旧于词：墓碑不落库", staleTombstone.tombstones.length, 0);
  eq("墓碑旧于词：changed=false", staleTombstone.changed, false);

  const tombState = makeState({ tombstones: [tomb("abandon", T1)] });
  const resurrected = mergeSyncPush(tombState, {
    words: [makeWord({ id: "w-new", updatedAt: T2 })],
  });
  eq("词比墓碑新：复活成功", resurrected.words.length, 1);
  eq("复活后墓碑被清除", resurrected.tombstones.length, 0);
  eq("复活 changed=true", resurrected.changed, true);

  const blocked = mergeSyncPush(tombState, {
    words: [makeWord({ id: "old-client", updatedAt: T0 })],
  });
  eq("词比墓碑旧：被墓碑压制", blocked.words.length, 0);
  eq("词比墓碑旧：changed=false", blocked.changed, false);

  const ownTombstoneOlder = mergeSyncPush(withWord, {
    tombstones: [tomb("abandon", T1)],
  });
  eq("同时间戳墓碑：删除优先（deletedAt>=updatedAt）", ownTombstoneOlder.words.length, 0);
}

// ─────────────────────────────────────────────────────────────
section("6. 同一请求：旧词墓碑 + 新词（改名语义）");
{
  const serverState = makeState({ words: [makeWord({ id: "w1" })] });
  const result = mergeSyncPush(serverState, {
    tombstones: [tomb("abandon", T2)],
    words: [
      makeWord({
        id: "w2",
        word: "quit",
        normalizedWord: "quit",
        meaningCn: "放弃；退出",
        updatedAt: T2,
      }),
    ],
  });
  eq("改名：新词存在", result.words.length, 1);
  eq("改名：新词为 quit", result.words[0].normalizedWord, "quit");
  eq("改名：旧词墓碑保留", result.tombstones.some((t) => t.normalizedWord === "abandon"), true);
  eq("改名：changed=true", result.changed, true);
}

// ─────────────────────────────────────────────────────────────
section("7. events：去重 / reviewedAt 新者胜 / wordId 重映射");
{
  const eventState = makeState({
    words: [makeWord({ id: "srv-1", updatedAt: T1 })],
    events: [makeEvent({ id: "e1", wordId: "srv-1", reviewedAt: T2, grade: "known" })],
  });

  const olderEvent = mergeSyncPush(eventState, {
    events: [makeEvent({ id: "e1", wordId: "srv-1", reviewedAt: T1, grade: "unknown" })],
  });
  eq("events 旧 reviewedAt 不覆盖", olderEvent.events[0].grade, "known");
  eq("events 旧 reviewedAt changed=false", olderEvent.changed, false);

  const newerEvent = mergeSyncPush(eventState, {
    events: [makeEvent({ id: "e1", wordId: "srv-1", reviewedAt: T3, grade: "vague" })],
  });
  eq("events 新 reviewedAt 覆盖", newerEvent.events[0].grade, "vague");
  eq("events 新 reviewedAt changed=true", newerEvent.changed, true);

  const appendOnly = mergeSyncPush(eventState, {
    events: [
      makeEvent({ id: "e1", wordId: "srv-1", reviewedAt: T2 }),
      makeEvent({ id: "e2", wordId: "srv-1", reviewedAt: T1 }),
    ],
  });
  eq("events 新 id 追加", appendOnly.events.length, 2);

  // incoming event 引用会被 canonical 化的本地 id
  const remap = mergeSyncPush(eventState, {
    words: [makeWord({ id: "cli-1", meaningCn: "客户端新", updatedAt: T3 })],
    events: [makeEvent({ id: "e9", wordId: "cli-1", reviewedAt: T3 })],
  });
  eq("event wordId 按 idMap 重映射", remap.events.find((e) => e.id === "e9").wordId, "srv-1");

  // 已有服务端事件引用的 wordId 也被重映射（历史脏 id）
  const dirtyState = makeState({
    words: [makeWord({ id: "srv-1", updatedAt: T1 })],
    events: [makeEvent({ id: "e-old", wordId: "ghost-id", reviewedAt: T1 })],
  });
  const dirtyRemap = mergeSyncPush(dirtyState, {
    words: [makeWord({ id: "ghost-id", meaningCn: "客户端", updatedAt: T2 })],
  });
  eq("已有事件 wordId 被重映射", dirtyRemap.events[0].wordId, "srv-1");
}

// ─────────────────────────────────────────────────────────────
section("8. captureInbox：LWW + wordId 重映射");
{
  const captureState = makeState({
    words: [makeWord({ id: "srv-1", updatedAt: T1 })],
    captureInbox: [makeCapture({ id: "c1", wordId: "srv-1", updatedAt: T2, text: "旧" })],
  });

  const older = mergeSyncPush(captureState, {
    captureInbox: [makeCapture({ id: "c1", wordId: "srv-1", updatedAt: T1, text: "更旧" })],
  });
  eq("capture 旧 updatedAt 不覆盖", older.captureInbox[0].text, "旧");
  eq("capture 旧 updatedAt changed=false", older.changed, false);

  const newer = mergeSyncPush(captureState, {
    captureInbox: [makeCapture({ id: "c1", wordId: "srv-1", updatedAt: T3, text: "新" })],
  });
  eq("capture 新 updatedAt 覆盖", newer.captureInbox[0].text, "新");
  eq("capture 新 updatedAt changed=true", newer.changed, true);

  const remap = mergeSyncPush(captureState, {
    words: [makeWord({ id: "cli-1", updatedAt: T3 })],
    captureInbox: [makeCapture({ id: "c2", wordId: "cli-1", updatedAt: T3 })],
  });
  eq(
    "capture wordId 按 idMap 重映射",
    remap.captureInbox.find((c) => c.id === "c2").wordId,
    "srv-1"
  );
}

// ─────────────────────────────────────────────────────────────
section("9. 全量一致推送 changed=false");
{
  const snapshot = makeState({
    words: [makeWord({ id: "w1", updatedAt: T1 })],
    events: [makeEvent({ id: "e1", wordId: "w1", reviewedAt: T1 })],
    captureInbox: [makeCapture({ id: "c1", wordId: "w1", updatedAt: T1 })],
    tombstones: [tomb("deleted-word", T1)],
  });
  const result = mergeSyncPush(snapshot, {
    full: true,
    words: snapshot.words,
    events: snapshot.events,
    captureInbox: snapshot.captureInbox,
    tombstones: snapshot.tombstones,
  });
  eq("全量一致：changed=false", result.changed, false);
  eq("全量一致：词数不变", result.words.length, 1);
  eq("全量一致：事件数不变", result.events.length, 1);
  eq("全量一致：收词箱不变", result.captureInbox.length, 1);
  eq("全量一致：墓碑不变", result.tombstones.length, 1);
}

// ─────────────────────────────────────────────────────────────
section("10. 校验：非法结构整请求拒绝 / 超限 413 标记");
{
  eq(
    "合法最小请求",
    validateSyncPushRequest({ words: [makeWord()] }).ok,
    true
  );
  eq(
    "words 非数组 → 非法",
    validateSyncPushRequest({ words: "x" }).ok,
    false
  );
  eq(
    "缺 normalizedWord → 非法",
    validateSyncPushRequest({ words: [{ ...makeWord(), normalizedWord: undefined }] }).ok,
    false
  );
  eq(
    "updatedAt 非法 → 非法",
    validateSyncPushRequest({ words: [{ ...makeWord(), updatedAt: "not-a-date" }] }).ok,
    false
  );
  eq(
    "events 缺 wordId → 非法",
    validateSyncPushRequest({ events: [{ ...makeEvent(), wordId: undefined }] }).ok,
    false
  );
  eq(
    "capture 缺 updatedAt → 非法",
    validateSyncPushRequest({ captureInbox: [{ ...makeCapture(), updatedAt: undefined }] }).ok,
    false
  );
  eq(
    "tombstones 缺 deletedAt → 非法",
    validateSyncPushRequest({ tombstones: [{ normalizedWord: "abandon" }] }).ok,
    false
  );
  eq(
    "非对象 body → 非法",
    validateSyncPushRequest([]).ok,
    false
  );

  const oversized = validateSyncPushRequest({
    words: new Array(SYNC_LIMITS.words + 1).fill(0),
  });
  eq("words 超容量：拒绝", oversized.ok, false);
  eq("words 超容量：tooLarge 标记", oversized.tooLarge, true);

  const normalized = validateSyncPushRequest({
    words: [makeWord({ normalizedWord: "  Abandon  " })],
    tombstones: [tomb("  Quit ", T1)],
  });
  eq("校验通过并归一化 word 键", normalized.value.words[0].normalizedWord, "abandon");
  eq("校验通过并归一化墓碑键", normalized.value.tombstones[0].normalizedWord, "quit");
}

// ─────────────────────────────────────────────────────────────
section("11. 容量上限检查");
{
  const overWords = checkSyncStateLimits({
    words: new Array(SYNC_LIMITS.words + 1),
    events: [],
    captureInbox: [],
    tombstones: [],
  });
  eq("words 超限被识别", overWords?.resource, "words");
  eq("words 超限 limit 正确", overWords?.limit, SYNC_LIMITS.words);

  const overEvents = checkSyncStateLimits({
    words: [],
    events: new Array(SYNC_LIMITS.events + 1),
    captureInbox: [],
    tombstones: [],
  });
  eq("events 超限被识别", overEvents?.resource, "events");

  const overCaptures = checkSyncStateLimits({
    words: [],
    events: [],
    captureInbox: new Array(SYNC_LIMITS.captureInbox + 1),
    tombstones: [],
  });
  eq("captureInbox 超限被识别", overCaptures?.resource, "captureInbox");

  const overTombstones = checkSyncStateLimits({
    words: [],
    events: [],
    captureInbox: [],
    tombstones: new Array(SYNC_LIMITS.tombstones + 1),
  });
  eq("tombstones 超限被识别", overTombstones?.resource, "tombstones");

  eq(
    "未超限返回 null",
    checkSyncStateLimits(makeState({ words: [makeWord()] })),
    null
  );
}

// ─────────────────────────────────────────────────────────────
section("12. 存储：惰性加载 / 原子持久化 / 0600 / revision 递增");
{
  __resetSyncStoreForTests();
  const initial = await readSyncState();
  eq("首次读取：revision=0", initial.revision, 0);
  eq("首次读取：空词库", initial.words.length, 0);
  eq("首次读取：不落盘", existsSync(getSyncStorePath()), false);

  const outcome = await updateSyncState((current) => ({
    next: { ...current, words: [...current.words, makeWord({ id: "store-1" })] },
    result: null,
    changed: true,
  }));
  eq("变更后 revision=1", outcome.revision, 1);
  eq("变更后 changed=true", outcome.changed, true);
  eq("持久化文件存在", existsSync(getSyncStorePath()), true);

  const stored = JSON.parse(readFileSync(getSyncStorePath(), "utf8"));
  eq("文件 version=1", stored.version, 1);
  eq("文件 revision=1", stored.revision, 1);
  eq("文件 words 数", stored.words.length, 1);
  if (process.platform !== "win32") {
    eq("文件权限 0600", statSync(getSyncStorePath()).mode & 0o777, 0o600);
  }

  const noChange = await updateSyncState((current) => ({
    next: current,
    result: null,
    changed: false,
  }));
  eq("无变化：revision 不变", noChange.revision, 1);
  eq("无变化：changed=false", noChange.changed, false);
  eq("无变化：updatedAt 不变", noChange.updatedAt, outcome.updatedAt);
}

// ─────────────────────────────────────────────────────────────
section("13. 存储：并发写串行（读-改-写不交错）");
{
  const concurrent = await Promise.all([
    updateSyncState((current) => ({
      next: { ...current, words: [...current.words, makeWord({ id: "c-a", normalizedWord: "a" })] },
      result: "a",
      changed: true,
    })),
    updateSyncState((current) => ({
      next: { ...current, words: [...current.words, makeWord({ id: "c-b", normalizedWord: "b" })] },
      result: "b",
      changed: true,
    })),
  ]);
  const revisions = concurrent.map((item) => item.revision).sort((a, b) => a - b);
  eq("并发写 revision 连续递增", revisions.join(","), "2,3");
  const state = await readSyncState();
  eq("并发写不丢数据：词数", state.words.length, 3);
  assert(
    "并发写包含两个新词",
    state.words.some((w) => w.id === "c-a") && state.words.some((w) => w.id === "c-b")
  );

  let threw = false;
  try {
    await updateSyncState(() => {
      throw new Error("boom");
    });
  } catch {
    threw = true;
  }
  eq("mutator 抛错会让本次 update 失败", threw, true);
  const recovered = await updateSyncState((current) => ({
    next: { ...current, words: [...current.words, makeWord({ id: "c-c", normalizedWord: "c" })] },
    result: null,
    changed: true,
  }));
  eq("mutator 抛错后队列仍可用（下一次 revision=4）", recovered.revision, 4);
}

// ─────────────────────────────────────────────────────────────
section("14. 存储：损坏文件 500 语义且不覆盖");
{
  const corruptDir = join(tempRoot, "corrupt");
  mkdirSync(corruptDir, { recursive: true });
  const corruptFile = join(corruptDir, "sync-store.json");
  const corruptContent = '{ "version": 1, "revision": ';
  writeFileSync(corruptFile, corruptContent, "utf8");

  process.env.VOCAB_DATA_DIR = corruptDir;
  __resetSyncStoreForTests();

  let caught = null;
  try {
    await readSyncState();
  } catch (error) {
    caught = error;
  }
  eq("损坏文件抛出 SyncStoreError", caught instanceof SyncStoreError, true);
  eq("损坏错误 code=CORRUPT", caught?.code, "CORRUPT");
  eq("损坏文件保持原样（未被覆盖）", readFileSync(corruptFile, "utf8"), corruptContent);

  // 版本不兼容也视为损坏
  writeFileSync(
    corruptFile,
    JSON.stringify({ version: 99, revision: 0, updatedAt: T0, words: [], events: [], captureInbox: [], tombstones: [] }),
    "utf8"
  );
  __resetSyncStoreForTests();
  let versionError = null;
  try {
    await readSyncState();
  } catch (error) {
    versionError = error;
  }
  eq("版本不兼容 code=CORRUPT", versionError?.code, "CORRUPT");

  process.env.VOCAB_DATA_DIR = dataDir;
  __resetSyncStoreForTests();
  const restored = await readSyncState();
  eq("切回正常目录仍可用", restored.words.length, 4);
}

// ── 清理与汇总 ──
rmSync(tempRoot, { recursive: true, force: true });

console.log(`\n${"─".repeat(52)}`);
console.log(`PASS ${pass} · FAIL ${failures.length}`);
if (failures.length > 0) {
  console.log("\n失败用例：");
  for (const failure of failures) console.log(` - ${failure}`);
  process.exitCode = 1;
} else {
  console.log("全部同步合并/存储用例通过 ✅");
}