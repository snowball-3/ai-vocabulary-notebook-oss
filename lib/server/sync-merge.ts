import type { CaptureItem, ReviewEvent, WordEntry } from "@/lib/types";
import type {
  SyncPushRequest,
  SyncState,
  SyncTombstone,
} from "@/lib/sync/types";

/**
 * 同步合并（纯函数，不碰磁盘/网络）。
 *
 * 规则（见 lib/sync/types.ts 与任务契约）：
 * - 词条按 normalizedWord 去重，updatedAt 新者胜；canonical id 取"已存在的那条"；
 * - 墓碑先于词条处理：deletedAt ≥ word.updatedAt → 删词；word 更新 → 删墓碑（复活）；
 * - 同一请求里墓碑先处理，随后才合并词条，支持"改名 = 旧词墓碑 + 新词"；
 * - 同一 id 出现在不同 normalizedWord → 视为重命名：删旧记录后按新词处理；
 * - events 按 id 去重（reviewedAt 新者胜）；captureInbox 按 id + updatedAt LWW；
 * - 返回 idMap（本地 id → canonical id），并同步重映射 events/captureInbox 的 wordId；
 * - changed 由"合并前后真实差异"判定（只改 idMap / 墓碑被更新词顶掉等不算变化），
 *   避免无意义的 revision 递增与 SSE 广播。
 */

export const SYNC_LIMITS = {
  words: 50000,
  events: 500000,
  captureInbox: 10000,
  tombstones: 50000,
} as const;

export type SyncLimitResource = keyof typeof SYNC_LIMITS;

export interface SyncCapacityIssue {
  resource: SyncLimitResource;
  limit: number;
  actual: number;
}

export interface SyncMergeResult {
  words: WordEntry[];
  events: ReviewEvent[];
  captureInbox: CaptureItem[];
  tombstones: SyncTombstone[];
  idMap: Record<string, string>;
  changed: boolean;
}

export type SyncMergeState = Pick<
  SyncState,
  "words" | "events" | "captureInbox" | "tombstones"
>;

export type SyncValidationResult =
  | { ok: true; value: SyncPushRequest }
  | { ok: false; message: string; tooLarge?: boolean };

/** normalizedWord 统一 trim + lower（同步键的唯一口径） */
export function normalizeSyncKey(value: string): string {
  return value.trim().toLowerCase();
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  return !Number.isNaN(Date.parse(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readArray(
  raw: Record<string, unknown>,
  key: string
): { ok: true; value: unknown[] } | { ok: false; message: string } {
  const value = raw[key];
  if (value === undefined || value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) {
    return { ok: false, message: `${key} 必须是数组` };
  }
  return { ok: true, value };
}

/**
 * 校验并归一化 SyncPushRequest。
 * - 必填字段/类型不对 → ok:false（路由返回 400，整请求不写）；
 * - 数组超过容量上限 → tooLarge:true（路由返回 413）。
 */
export function validateSyncPushRequest(raw: unknown): SyncValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }

  const wordsRaw = readArray(raw, "words");
  if (!wordsRaw.ok) return wordsRaw;
  const eventsRaw = readArray(raw, "events");
  if (!eventsRaw.ok) return eventsRaw;
  const capturesRaw = readArray(raw, "captureInbox");
  if (!capturesRaw.ok) return capturesRaw;
  const tombstonesRaw = readArray(raw, "tombstones");
  if (!tombstonesRaw.ok) return tombstonesRaw;

  if (wordsRaw.value.length > SYNC_LIMITS.words) {
    return { ok: false, message: "words 数量超出服务端上限", tooLarge: true };
  }
  if (eventsRaw.value.length > SYNC_LIMITS.events) {
    return { ok: false, message: "events 数量超出服务端上限", tooLarge: true };
  }
  if (capturesRaw.value.length > SYNC_LIMITS.captureInbox) {
    return {
      ok: false,
      message: "captureInbox 数量超出服务端上限",
      tooLarge: true,
    };
  }
  if (tombstonesRaw.value.length > SYNC_LIMITS.tombstones) {
    return { ok: false, message: "tombstones 数量超出服务端上限", tooLarge: true };
  }

  if (raw.baseRevision !== undefined && typeof raw.baseRevision !== "number") {
    return { ok: false, message: "baseRevision 必须是数字" };
  }
  if (raw.full !== undefined && typeof raw.full !== "boolean") {
    return { ok: false, message: "full 必须是布尔值" };
  }

  const words: WordEntry[] = [];
  for (let index = 0; index < wordsRaw.value.length; index += 1) {
    const entry = wordsRaw.value[index];
    if (!isRecord(entry)) {
      return { ok: false, message: `words[${index}] 必须是对象` };
    }
    if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
      return { ok: false, message: `words[${index}].id 缺失或类型错误` };
    }
    if (typeof entry.word !== "string" || entry.word.trim().length === 0) {
      return { ok: false, message: `words[${index}].word 缺失或类型错误` };
    }
    if (
      typeof entry.normalizedWord !== "string" ||
      entry.normalizedWord.trim().length === 0
    ) {
      return {
        ok: false,
        message: `words[${index}].normalizedWord 缺失或类型错误`,
      };
    }
    if (!isValidIsoDate(entry.updatedAt)) {
      return { ok: false, message: `words[${index}].updatedAt 时间无效` };
    }
    const normalizedWord = normalizeSyncKey(entry.normalizedWord);
    if (!normalizedWord) {
      return {
        ok: false,
        message: `words[${index}].normalizedWord 归一化后为空`,
      };
    }
    words.push({
      ...(entry as unknown as WordEntry),
      id: entry.id,
      word: entry.word.trim(),
      normalizedWord,
    });
  }

  const events: ReviewEvent[] = [];
  for (let index = 0; index < eventsRaw.value.length; index += 1) {
    const entry = eventsRaw.value[index];
    if (!isRecord(entry)) {
      return { ok: false, message: `events[${index}] 必须是对象` };
    }
    if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
      return { ok: false, message: `events[${index}].id 缺失或类型错误` };
    }
    if (typeof entry.wordId !== "string" || entry.wordId.trim().length === 0) {
      return { ok: false, message: `events[${index}].wordId 缺失或类型错误` };
    }
    if (!isValidIsoDate(entry.reviewedAt)) {
      return { ok: false, message: `events[${index}].reviewedAt 时间无效` };
    }
    events.push({ ...(entry as unknown as ReviewEvent), id: entry.id });
  }

  const captureInbox: CaptureItem[] = [];
  for (let index = 0; index < capturesRaw.value.length; index += 1) {
    const entry = capturesRaw.value[index];
    if (!isRecord(entry)) {
      return { ok: false, message: `captureInbox[${index}] 必须是对象` };
    }
    if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
      return { ok: false, message: `captureInbox[${index}].id 缺失或类型错误` };
    }
    if (!isValidIsoDate(entry.updatedAt)) {
      return {
        ok: false,
        message: `captureInbox[${index}].updatedAt 时间无效`,
      };
    }
    const normalizedWord =
      typeof entry.normalizedWord === "string" && entry.normalizedWord.trim()
        ? normalizeSyncKey(entry.normalizedWord)
        : "";
    captureInbox.push({
      ...(entry as unknown as CaptureItem),
      id: entry.id,
      updatedAt: entry.updatedAt,
      ...(normalizedWord ? { normalizedWord } : {}),
    });
  }

  const tombstones: SyncTombstone[] = [];
  for (let index = 0; index < tombstonesRaw.value.length; index += 1) {
    const entry = tombstonesRaw.value[index];
    if (!isRecord(entry)) {
      return { ok: false, message: `tombstones[${index}] 必须是对象` };
    }
    if (
      typeof entry.normalizedWord !== "string" ||
      entry.normalizedWord.trim().length === 0
    ) {
      return {
        ok: false,
        message: `tombstones[${index}].normalizedWord 缺失或类型错误`,
      };
    }
    if (!isValidIsoDate(entry.deletedAt)) {
      return { ok: false, message: `tombstones[${index}].deletedAt 时间无效` };
    }
    const normalizedWord = normalizeSyncKey(entry.normalizedWord);
    if (!normalizedWord) {
      return {
        ok: false,
        message: `tombstones[${index}].normalizedWord 归一化后为空`,
      };
    }
    tombstones.push({ normalizedWord, deletedAt: entry.deletedAt });
  }

  return {
    ok: true,
    value: {
      ...(typeof raw.baseRevision === "number"
        ? { baseRevision: raw.baseRevision }
        : {}),
      ...(typeof raw.full === "boolean" ? { full: raw.full } : {}),
      words,
      events,
      captureInbox,
      tombstones,
    },
  };
}

/** 容量检查：超出返回问题描述（供路由返回 413） */
export function checkSyncStateLimits(
  state: SyncMergeState
): SyncCapacityIssue | null {
  const checks: Array<[SyncLimitResource, number, number]> = [
    ["words", state.words.length, SYNC_LIMITS.words],
    ["events", state.events.length, SYNC_LIMITS.events],
    ["captureInbox", state.captureInbox.length, SYNC_LIMITS.captureInbox],
    ["tombstones", state.tombstones.length, SYNC_LIMITS.tombstones],
  ];
  for (const [resource, actual, limit] of checks) {
    if (actual > limit) return { resource, limit, actual };
  }
  return null;
}

function readTime(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

// ── 「真实变化」比对（合并前后）──

function wordsDiffer(
  before: Map<string, WordEntry>,
  beforeLength: number,
  after: WordEntry[]
): boolean {
  if (beforeLength !== after.length) return true;
  for (const word of after) {
    const key = normalizeSyncKey(word.normalizedWord || word.word);
    const previous = before.get(key);
    if (!previous) return true;
    if (previous.id !== word.id || previous.updatedAt !== word.updatedAt) {
      return true;
    }
  }
  return false;
}

function eventsDiffer(
  before: Map<string, ReviewEvent>,
  beforeLength: number,
  after: ReviewEvent[]
): boolean {
  if (beforeLength !== after.length) return true;
  for (const event of after) {
    const previous = before.get(event.id);
    if (!previous) return true;
    if (
      previous.reviewedAt !== event.reviewedAt ||
      previous.wordId !== event.wordId
    ) {
      return true;
    }
  }
  return false;
}

function capturesDiffer(
  before: Map<string, CaptureItem>,
  beforeLength: number,
  after: CaptureItem[]
): boolean {
  if (beforeLength !== after.length) return true;
  for (const item of after) {
    const previous = before.get(item.id);
    if (!previous) return true;
    if (
      previous.updatedAt !== item.updatedAt ||
      (previous.wordId ?? null) !== (item.wordId ?? null)
    ) {
      return true;
    }
  }
  return false;
}

function tombstonesDiffer(
  before: Map<string, SyncTombstone>,
  beforeLength: number,
  after: SyncTombstone[]
): boolean {
  if (beforeLength !== after.length) return true;
  for (const tombstone of after) {
    const previous = before.get(tombstone.normalizedWord);
    if (!previous || previous.deletedAt !== tombstone.deletedAt) return true;
  }
  return false;
}

/**
 * 合并一次 push 到当前服务端状态：
 * 墓碑优先 → 词条（LWW + canonical id + rename）→ 事件 → 收词箱 → wordId 重映射。
 */
export function mergeSyncPush(
  state: SyncMergeState,
  request: SyncPushRequest
): SyncMergeResult {
  // ── 合并前快照（只用于判断是否有真实变化）──
  const beforeWordByKey = new Map<string, WordEntry>();
  for (const word of state.words) {
    const key = normalizeSyncKey(word.normalizedWord || word.word);
    if (!key || beforeWordByKey.has(key)) continue;
    beforeWordByKey.set(key, word);
  }
  const beforeEvents = new Map<string, ReviewEvent>();
  for (const event of state.events) beforeEvents.set(event.id, event);
  const beforeCaptures = new Map<string, CaptureItem>();
  for (const item of state.captureInbox) beforeCaptures.set(item.id, item);
  const beforeTombstones = new Map<string, SyncTombstone>();
  for (const tombstone of state.tombstones) {
    const key = normalizeSyncKey(tombstone.normalizedWord);
    if (!key) continue;
    const existing = beforeTombstones.get(key);
    if (!existing || readTime(tombstone.deletedAt) > readTime(existing.deletedAt)) {
      beforeTombstones.set(key, tombstone);
    }
  }

  // ── 工作集合 ──
  const wordByKey = new Map<string, WordEntry>(beforeWordByKey);
  const idToKey = new Map<string, string>();
  for (const [key, word] of wordByKey) idToKey.set(word.id, key);

  const tombstoneByKey = new Map<string, SyncTombstone>();
  for (const [key, tombstone] of beforeTombstones) {
    tombstoneByKey.set(key, { ...tombstone, normalizedWord: key });
  }

  function removeWordByKey(key: string): boolean {
    const word = wordByKey.get(key);
    if (!word) return false;
    wordByKey.delete(key);
    if (idToKey.get(word.id) === key) idToKey.delete(word.id);
    return true;
  }

  function setWord(word: WordEntry): void {
    const key = normalizeSyncKey(word.normalizedWord || word.word);
    if (!key) return;
    removeWordByKey(key);
    wordByKey.set(key, word);
    idToKey.set(word.id, key);
  }

  // ── 1) 墓碑先处理：合并墓碑（deletedAt 新者胜） ──
  for (const incoming of request.tombstones ?? []) {
    const key = normalizeSyncKey(incoming.normalizedWord);
    if (!key) continue;
    const existing = tombstoneByKey.get(key);
    if (!existing) {
      tombstoneByKey.set(key, { normalizedWord: key, deletedAt: incoming.deletedAt });
      continue;
    }
    if (readTime(incoming.deletedAt) > readTime(existing.deletedAt)) {
      tombstoneByKey.set(key, { normalizedWord: key, deletedAt: incoming.deletedAt });
    }
  }

  // ── 2) 墓碑 vs 词条：删除优先（deletedAt >= updatedAt 删词），否则词更新删墓碑 ──
  for (const [key, tombstone] of Array.from(tombstoneByKey.entries())) {
    const word = wordByKey.get(key);
    if (!word) continue;
    const deletedAt = readTime(tombstone.deletedAt);
    const updatedAt = readTime(word.updatedAt);
    if (deletedAt >= updatedAt) {
      removeWordByKey(key);
    } else {
      tombstoneByKey.delete(key);
    }
  }

  // ── 3) 合并词条（墓碑之后；canonical id 取已存在的） ──
  const idMap: Record<string, string> = {};
  for (const incoming of request.words ?? []) {
    const key = normalizeSyncKey(incoming.normalizedWord || incoming.word);
    if (!key) continue;

    // 被更新的墓碑挡住：除非客户端词条比墓碑新（复活）
    const tombstone = tombstoneByKey.get(key);
    if (tombstone) {
      if (readTime(incoming.updatedAt) > readTime(tombstone.deletedAt)) {
        tombstoneByKey.delete(key);
      } else {
        continue;
      }
    }

    // 同一 id 出现在别的 normalizedWord：视为重命名，先删旧记录
    const existingKeyForId = idToKey.get(incoming.id);
    if (existingKeyForId && existingKeyForId !== key) {
      removeWordByKey(existingKeyForId);
    }

    const existing = wordByKey.get(key);
    if (!existing) {
      setWord({ ...incoming, normalizedWord: key });
      continue;
    }

    if (existing.id === incoming.id) {
      if (readTime(incoming.updatedAt) > readTime(existing.updatedAt)) {
        setWord({ ...incoming, normalizedWord: key });
      }
      continue;
    }

    // 不同 id 同词：canonical id 用服务端已存在的 id
    idMap[incoming.id] = existing.id;
    if (readTime(incoming.updatedAt) > readTime(existing.updatedAt)) {
      setWord({ ...incoming, id: existing.id, normalizedWord: key });
    }
  }

  // ── 4) 事件：按 id 去重，reviewedAt 新者胜；wordId 按 idMap 重映射 ──
  const eventById = new Map<string, ReviewEvent>();
  for (const event of state.events) eventById.set(event.id, event);
  for (const incoming of request.events ?? []) {
    const mappedWordId = idMap[incoming.wordId] ?? incoming.wordId;
    const candidate: ReviewEvent =
      mappedWordId === incoming.wordId
        ? incoming
        : { ...incoming, wordId: mappedWordId };
    const existing = eventById.get(candidate.id);
    if (!existing) {
      eventById.set(candidate.id, candidate);
      continue;
    }
    if (readTime(candidate.reviewedAt) > readTime(existing.reviewedAt)) {
      eventById.set(candidate.id, candidate);
    }
  }
  const events: ReviewEvent[] = [];
  for (const event of eventById.values()) {
    const mappedWordId = idMap[event.wordId];
    if (mappedWordId && mappedWordId !== event.wordId) {
      events.push({ ...event, wordId: mappedWordId });
    } else {
      events.push(event);
    }
  }

  // ── 5) 收词箱：按 id + updatedAt LWW；wordId 按 idMap 重映射 ──
  const captureById = new Map<string, CaptureItem>();
  for (const item of state.captureInbox) captureById.set(item.id, item);
  for (const incoming of request.captureInbox ?? []) {
    const mappedWordId = incoming.wordId
      ? idMap[incoming.wordId] ?? incoming.wordId
      : incoming.wordId;
    const candidate: CaptureItem =
      mappedWordId === incoming.wordId
        ? incoming
        : { ...incoming, wordId: mappedWordId };
    const existing = captureById.get(candidate.id);
    if (!existing) {
      captureById.set(candidate.id, candidate);
      continue;
    }
    if (readTime(candidate.updatedAt) > readTime(existing.updatedAt)) {
      captureById.set(candidate.id, candidate);
    }
  }
  const captureInbox: CaptureItem[] = [];
  for (const item of captureById.values()) {
    const mappedWordId = item.wordId ? idMap[item.wordId] : undefined;
    if (mappedWordId && mappedWordId !== item.wordId) {
      captureInbox.push({ ...item, wordId: mappedWordId });
    } else {
      captureInbox.push(item);
    }
  }

  const words = Array.from(wordByKey.values());
  const tombstones = Array.from(tombstoneByKey.values());

  const changed =
    wordsDiffer(beforeWordByKey, state.words.length, words) ||
    eventsDiffer(beforeEvents, state.events.length, events) ||
    capturesDiffer(beforeCaptures, state.captureInbox.length, captureInbox) ||
    tombstonesDiffer(beforeTombstones, state.tombstones.length, tombstones);

  return { words, events, captureInbox, tombstones, idMap, changed };
}
