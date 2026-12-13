/**
 * 纯函数测试：lib/sync/apply.ts 的合并计划（LWW / 墓碑 / idMap）。
 *
 * 用法：node scripts/test-sync-apply.mjs
 * 思路：lib/sync/apply.ts 只有 type-only import，用 TypeScript 编译器转译成 ESM 后动态 import。
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";

const source = await readFile(new URL("../lib/sync/apply.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const dir = await mkdtemp(path.join(tmpdir(), "sync-apply-test-"));
const file = path.join(dir, "apply.mjs");
await writeFile(file, outputText, "utf8");
const { planSyncApply } = await import(pathToFileURL(file).href);

function word(id, normalizedWord, updatedAt) {
  return {
    id,
    word: normalizedWord,
    normalizedWord,
    meaningCn: `${normalizedWord} 的释义`,
    collocations: [],
    tags: [],
    uncertain: false,
    phoneticSource: "ai",
    definitionSource: "deepseek",
    audioSource: "browser_tts",
    reviewStage: 0,
    nextReviewAt: updatedAt,
    correctCount: 0,
    wrongCount: 0,
    createdAt: updatedAt,
    updatedAt,
  };
}
function event(id, wordId, reviewedAt) {
  return {
    id,
    wordId,
    word: "w",
    grade: "known",
    reviewedAt,
    reviewStageBefore: 0,
    reviewStageAfter: 1,
    nextReviewAt: reviewedAt,
    intervalDays: 1,
    elapsedDays: 0,
  };
}
function captureItem(id, wordId, updatedAt) {
  return {
    id,
    text: "w",
    normalizedWord: "w",
    status: "pending",
    attempts: 0,
    wordId,
    createdAt: updatedAt,
    updatedAt,
  };
}
function snapshot(local) {
  return {
    words: local.words ?? [],
    events: local.events ?? [],
    captureInbox: local.captureInbox ?? [],
    tombstones: local.tombstones ?? [],
  };
}
function remoteState(remote) {
  return {
    revision: remote.revision ?? 1,
    updatedAt: remote.updatedAt ?? "2024-01-02T00:00:00.000Z",
    words: remote.words ?? [],
    events: remote.events ?? [],
    captureInbox: remote.captureInbox ?? [],
    tombstones: remote.tombstones ?? [],
  };
}

// 1) 远程更新的词覆盖本地（同词不同 id）：删本地 id + 写远程词
{
  const local = snapshot({
    words: [word("L1", "apple", "2024-01-01T00:00:00.000Z")],
    events: [event("e1", "L1", "2024-01-01T00:00:00.000Z")],
  });
  const remote = remoteState({
    words: [word("S1", "apple", "2024-01-02T00:00:00.000Z")],
  });
  const plan = planSyncApply(local, remote);
  assert.equal(plan.words.length, 1);
  assert.equal(plan.words[0].id, "S1");
  assert.deepEqual(plan.wordIdsToDelete, ["L1"]);
  // 本地事件引用的 id 一并改写
  assert.equal(plan.events[0].id, "e1");
  assert.equal(plan.events[0].wordId, "S1");
}

// 2) 本地更新的词不被覆盖，且不删除本地词
{
  const local = snapshot({ words: [word("L1", "apple", "2024-01-03T00:00:00.000Z")] });
  const remote = remoteState({ words: [word("S1", "apple", "2024-01-02T00:00:00.000Z")] });
  const plan = planSyncApply(local, remote);
  assert.equal(plan.words.length, 0);
  assert.equal(plan.wordIdsToDelete.length, 0);
}

// 3) 墓碑比本地词新 → 删词 + 记墓碑
{
  const local = snapshot({ words: [word("L1", "apple", "2024-01-01T00:00:00.000Z")] });
  const remote = remoteState({
    tombstones: [{ normalizedWord: "apple", deletedAt: "2024-01-02T00:00:00.000Z" }],
  });
  const plan = planSyncApply(local, remote);
  assert.deepEqual(plan.wordIdsToDelete, ["L1"]);
  assert.equal(plan.tombstones.length, 1);
}

// 4) 墓碑比本地词旧 → 本地词保留
{
  const local = snapshot({ words: [word("L1", "apple", "2024-01-03T00:00:00.000Z")] });
  const remote = remoteState({
    tombstones: [{ normalizedWord: "apple", deletedAt: "2024-01-02T00:00:00.000Z" }],
  });
  const plan = planSyncApply(local, remote);
  assert.equal(plan.wordIdsToDelete.length, 0);
  assert.equal(plan.tombstones.length, 0);
}

// 4b) 时间相同（deletedAt == updatedAt）→ 与服务端一致：删词
{
  const local = snapshot({ words: [word("L1", "apple", "2024-01-02T00:00:00.000Z")] });
  const remote = remoteState({
    tombstones: [{ normalizedWord: "apple", deletedAt: "2024-01-02T00:00:00.000Z" }],
  });
  const plan = planSyncApply(local, remote);
  assert.deepEqual(plan.wordIdsToDelete, ["L1"]);
  assert.equal(plan.tombstones.length, 1);
}

// 5) idMap：本地 id 换成服务端 canonical id，事件/收词箱引用一起改
{
  const local = snapshot({
    words: [word("L1", "apple", "2024-01-01T00:00:00.000Z")],
    events: [event("e1", "L1", "2024-01-01T00:00:00.000Z")],
    captureInbox: [captureItem("c1", "L1", "2024-01-01T00:00:00.000Z")],
  });
  const plan = planSyncApply(local, remoteState({}), { L1: "S9" });
  assert.deepEqual(plan.wordIdsToDelete, ["L1"]);
  assert.equal(plan.words[0].id, "S9");
  assert.equal(plan.events[0].wordId, "S9");
  assert.equal(plan.captureInbox[0].wordId, "S9");
}

// 6) 复习事件 append-only：按 id 去重，reviewedAt 新者胜
{
  const local = snapshot({ events: [event("e1", "L1", "2024-01-02T00:00:00.000Z")] });
  const remote = remoteState({
    events: [
      event("e1", "L1", "2024-01-01T00:00:00.000Z"), // 更旧 → 忽略
      event("e2", "S1", "2024-01-02T00:00:00.000Z"), // 新事件 → 追加
    ],
  });
  const plan = planSyncApply(local, remote);
  assert.equal(plan.events.length, 1);
  assert.equal(plan.events[0].id, "e2");
}

// 7) 收词箱 updatedAt LWW
{
  const local = snapshot({ captureInbox: [captureItem("c1", null, "2024-01-03T00:00:00.000Z")] });
  const remote = remoteState({
    captureInbox: [
      captureItem("c1", null, "2024-01-02T00:00:00.000Z"), // 更旧 → 忽略
      captureItem("c2", null, "2024-01-02T00:00:00.000Z"), // 新条目 → 添加
    ],
  });
  const plan = planSyncApply(local, remote);
  assert.equal(plan.captureInbox.length, 1);
  assert.equal(plan.captureInbox[0].id, "c2");
}

// 8) 远程词 id 与本地另一个词条 id 冲突（脏数据）：删掉占用者后写入
{
  const local = snapshot({
    words: [
      word("X1", "banana", "2024-01-01T00:00:00.000Z"),
      word("X2", "cherry", "2024-01-01T00:00:00.000Z"),
    ],
  });
  const remote = remoteState({ words: [word("X1", "cherry", "2024-01-02T00:00:00.000Z")] });
  const plan = planSyncApply(local, remote);
  // X2/cherry 被 X1 占用者的远程词取代：删 X2；X1 直接由 put 覆盖（无需 delete）
  assert.deepEqual(plan.wordIdsToDelete, ["X2"]);
  assert.equal(plan.words.length, 1);
  assert.equal(plan.words[0].id, "X1");
  assert.equal(plan.words[0].normalizedWord, "cherry");
}

console.log("sync apply plan tests passed (9 cases)");
