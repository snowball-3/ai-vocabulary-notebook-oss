import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  BackupSettings,
  CaptureItem,
  CaptureStatus,
  ReviewEvent,
  WordEntry,
} from "@/lib/types";
import type { BackupSnapshot, WordStorage } from "@/lib/storage/index";
import type { LocalSyncSnapshot, SyncTombstone } from "@/lib/sync/types";
import { planIdMapApply, planSyncApply } from "@/lib/sync/apply";
import {
  markCaptureDirty,
  markEventDirty,
  markFullSyncNeeded,
  markTombstoneDirty,
  markWordDirty,
} from "@/lib/sync/dirty";
import { scheduleReview } from "@/lib/scheduler";
import { dateKeyFromIso, daysBetweenIso, toLocalDateKey } from "@/lib/date";
import { generateId, normalizeWord } from "@/lib/utils";

interface VocabDB extends DBSchema {
  words: {
    key: string;
    value: WordEntry;
    indexes: {
      normalizedWord: string;
      nextReviewAt: string;
    };
  };
  review_events: {
    key: string;
    value: ReviewEvent;
    indexes: {
      reviewedAt: string;
      wordId: string;
    };
  };
  capture_inbox: {
    key: string;
    value: CaptureItem;
    indexes: {
      status: CaptureStatus;
    };
  };
  snapshots: {
    key: string;
    value: BackupSnapshot;
    indexes: {
      createdAt: string;
    };
  };
  /** 同步墓碑：删除/改名后写这里，避免被别的设备/旧快照推回来 */
  tombstones: {
    key: string;
    value: SyncTombstone;
  };
}

const DB_NAME = "ai-vocabulary-notebook";
const STORE_NAME = "words" as const;
const EVENT_STORE = "review_events" as const;
const CAPTURE_STORE = "capture_inbox" as const;
const SNAPSHOT_STORE = "snapshots" as const;
const TOMBSTONE_STORE = "tombstones" as const;

/**
 * v1: words；v2: + capture_inbox / snapshots；v3: + review_events；
 * v4: + tombstones（多端同步墓碑）—— 只增量建 store，旧数据零迁移
 */
const DB_VERSION = 4;

/** 快照保留策略：按 createdAt 倒序最多保留 5 份 */
const MAX_SNAPSHOTS = 5;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** 保留 2 位小数（间隔天数） */
function roundTo2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

let dbPromise: Promise<IDBPDatabase<VocabDB>> | undefined;

function getDB(): Promise<IDBPDatabase<VocabDB>> {
  if (!dbPromise) {
    dbPromise = openDB<VocabDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion) {
        // v0 → v1（全新浏览器）：建 words
        if (oldVersion < 1) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("normalizedWord", "normalizedWord", { unique: true });
          store.createIndex("nextReviewAt", "nextReviewAt");
        }
        // v1 → v2：只新增两个 store；words 原样保留，旧数据零迁移
        if (oldVersion < 2) {
          const inbox = db.createObjectStore(CAPTURE_STORE, { keyPath: "id" });
          inbox.createIndex("status", "status");

          const snapshots = db.createObjectStore(SNAPSHOT_STORE, { keyPath: "id" });
          snapshots.createIndex("createdAt", "createdAt");
        }
        // v2 → v3：只新增复习事件日志（append-only）；旧词条没有历史事件，统计显示 0
        if (oldVersion < 3) {
          const events = db.createObjectStore(EVENT_STORE, { keyPath: "id" });
          events.createIndex("reviewedAt", "reviewedAt");
          events.createIndex("wordId", "wordId");
        }
        // v3 → v4：只新增同步墓碑；旧数据零迁移
        if (oldVersion < 4) {
          db.createObjectStore(TOMBSTONE_STORE, { keyPath: "normalizedWord" });
        }
      },
      blocked() {
        // 另一个标签页仍持有旧版本连接：升级会挂起直到对方关闭。
        // 这里只提示，不重试，避免出现两个并发 openDB 请求。
        console.warn(
          "[storage] IndexedDB 升级被其他标签页占用，关闭旧页面后会自动完成"
        );
      },
    }).catch((error: unknown) => {
      // 失败后清空单例，允许用户刷新/重试时重新打开
      dbPromise = undefined;
      throw error;
    });
  }
  return dbPromise;
}

/** 事务内发现冲突时主动 abort，并吞掉 idb 的 done rejection，避免未处理 Promise */
function abortTransaction(tx: { abort: () => void; done: Promise<void> }): void {
  try {
    tx.abort();
  } catch {
    // 事务可能已结束，忽略
  }
  void tx.done.catch(() => {
    // abort 后 done 必然 reject，这里静默处理
  });
}

async function writeSnapshot(
  label: string,
  settings: BackupSettings | null
): Promise<BackupSnapshot> {
  const db = await getDB();
  const words = await db.getAll(STORE_NAME);
  const createdAt = new Date().toISOString();
  const snapshot: BackupSnapshot = {
    id: generateId(),
    label,
    createdAt,
    wordCount: words.length,
    words,
    settings: settings ?? null,
  };

  const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
  await tx.store.add(snapshot);
  const all = await tx.store.getAll();
  // createdAt 是 ISO 字符串，字典序即时间序；同毫秒时用 id 兜底保证确定性
  all.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  });
  for (const stale of all.slice(MAX_SNAPSHOTS)) {
    await tx.store.delete(stale.id);
  }
  await tx.done;
  return snapshot;
}

async function readSnapshot(id: string): Promise<BackupSnapshot | undefined> {
  const db = await getDB();
  return db.get(SNAPSHOT_STORE, id);
}

export const storage: WordStorage = {
  async getAllWords() {
    const db = await getDB();
    return db.getAll(STORE_NAME);
  },

  async getWordById(id) {
    const db = await getDB();
    return db.get(STORE_NAME, id);
  },

  async getWordByNormalizedWord(normalizedWord) {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME);
    return tx.store.index("normalizedWord").get(normalizedWord);
  },

  async addWord(word) {
    const db = await getDB();
    const tx = db.transaction([STORE_NAME, TOMBSTONE_STORE], "readwrite");
    const wordStore = tx.objectStore(STORE_NAME);
    const tombstoneStore = tx.objectStore(TOMBSTONE_STORE);
    const existing = await wordStore.index("normalizedWord").get(word.normalizedWord);
    if (existing) {
      abortTransaction(tx);
      throw new Error("DUPLICATE");
    }
    await wordStore.add(word);
    // 重新收录同名单词：清掉旧墓碑，否则同步时会被别的设备/服务端删掉
    await tombstoneStore.delete(word.normalizedWord);
    await tx.done;
    markWordDirty(word.id);
  },

  async updateWord(id, patch) {
    const db = await getDB();
    const tx = db.transaction([STORE_NAME, TOMBSTONE_STORE], "readwrite");
    const wordStore = tx.objectStore(STORE_NAME);
    const tombstoneStore = tx.objectStore(TOMBSTONE_STORE);
    const existing = await wordStore.get(id);
    if (!existing) {
      abortTransaction(tx);
      throw new Error("NOT_FOUND");
    }

    const nextWord =
      typeof patch.word === "string" ? patch.word.trim() : existing.word;
    if (!nextWord) {
      abortTransaction(tx);
      throw new Error("INVALID_WORD");
    }

    const wordChanged = nextWord !== existing.word;
    let nextNormalized = existing.normalizedWord;
    if (wordChanged) {
      nextNormalized = normalizeWord(nextWord);
      // 事务内唯一性检查：唯一索引是最后防线，这里先给出可读的 DUPLICATE 语义
      if (nextNormalized !== existing.normalizedWord) {
        const conflict = await wordStore
          .index("normalizedWord")
          .get(nextNormalized);
        if (conflict && conflict.id !== id) {
          abortTransaction(tx);
          throw new Error("DUPLICATE");
        }
      }
    }

    const updated: WordEntry = {
      ...existing,
      ...patch,
      id: existing.id,
      // word 变化必须重算 normalizedWord；createdAt 不被 patch 覆盖
      word: nextWord,
      normalizedWord: nextNormalized,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    await wordStore.put(updated);
    const renamed = nextNormalized !== existing.normalizedWord;
    if (renamed) {
      // 改名 = 旧词形删除 + 新词形新增：给旧词形记墓碑，清掉新词形可能存在的墓碑
      await tombstoneStore.put({
        normalizedWord: existing.normalizedWord,
        deletedAt: updated.updatedAt,
      });
    }
    await tombstoneStore.delete(nextNormalized);
    await tx.done;

    markWordDirty(updated.id);
    if (renamed) markTombstoneDirty(existing.normalizedWord);
  },

  async deleteWord(id) {
    const db = await getDB();
    const tx = db.transaction([STORE_NAME, TOMBSTONE_STORE], "readwrite");
    const wordStore = tx.objectStore(STORE_NAME);
    const tombstoneStore = tx.objectStore(TOMBSTONE_STORE);
    const existing = await wordStore.get(id);
    if (existing) {
      await wordStore.delete(id);
      await tombstoneStore.put({
        normalizedWord: existing.normalizedWord,
        deletedAt: new Date().toISOString(),
      });
    }
    await tx.done;
    // 墓碑参与同步：其它设备/服务端据此删除同名词，避免"删了又被推回来"
    if (existing) markTombstoneDirty(existing.normalizedWord);
  },

  async searchWords(query) {
    const db = await getDB();
    const all = await db.getAll(STORE_NAME);
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (w) =>
        w.word.toLowerCase().includes(q) ||
        w.normalizedWord.includes(q) ||
        w.meaningCn.toLowerCase().includes(q) ||
        (w.meaningEn?.toLowerCase().includes(q) ?? false)
    );
  },

  async getDueWords(now = new Date()) {
    const db = await getDB();
    const all = await db.getAll(STORE_NAME);
    return all.filter((w) => new Date(w.nextReviewAt) <= now);
  },

  async updateReview(id, result) {
    const db = await getDB();
    // 跨 store 单事务：词条状态与复习事件要么一起成功，要么一起回滚
    const tx = db.transaction([STORE_NAME, EVENT_STORE], "readwrite");
    const wordStore = tx.objectStore(STORE_NAME);
    const eventStore = tx.objectStore(EVENT_STORE);

    const word = await wordStore.get(id);
    if (!word) {
      abortTransaction(tx);
      throw new Error("NOT_FOUND");
    }

    const reviewStageBefore = word.reviewStage;
    const now = new Date();
    const reviewedAt = now.toISOString();
    // 当前算法（fsrs 默认 / ladder 回退）决定 nextReviewAt 与卡片状态
    const scheduled = scheduleReview(word, result, now);

    const updated: WordEntry = {
      ...word,
      reviewStage: scheduled.reviewStage,
      nextReviewAt: scheduled.nextReviewAt,
      fsrs: scheduled.fsrsCard,
      lastReviewedAt: reviewedAt,
      correctCount: result === "known" ? word.correctCount + 1 : word.correctCount,
      wrongCount: result === "unknown" ? word.wrongCount + 1 : word.wrongCount,
      updatedAt: reviewedAt,
    };

    const intervalDays = roundTo2(
      (new Date(scheduled.nextReviewAt).getTime() - now.getTime()) / MS_PER_DAY
    );
    const elapsedBase = word.lastReviewedAt ?? word.createdAt;
    const event: ReviewEvent = {
      id: generateId(),
      wordId: id,
      word: word.word,
      grade: result,
      reviewedAt,
      reviewStageBefore,
      reviewStageAfter: scheduled.reviewStage,
      nextReviewAt: scheduled.nextReviewAt,
      intervalDays,
      elapsedDays: daysBetweenIso(elapsedBase, reviewedAt),
      source: "review",
      scheduler: scheduled.scheduler,
    };

    await wordStore.put(updated);
    await eventStore.add(event);
    await tx.done;
    markWordDirty(id);
    markEventDirty(event.id);
    return updated;
  },

  async exportWords() {
    const db = await getDB();
    return db.getAll(STORE_NAME);
  },

  async importWords(words) {
    const db = await getDB();
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const dirtyIds: string[] = [];

    for (const word of words) {
      const tx = db.transaction([STORE_NAME, TOMBSTONE_STORE], "readwrite");
      const wordStore = tx.objectStore(STORE_NAME);
      const tombstoneStore = tx.objectStore(TOMBSTONE_STORE);
      const existing = await wordStore
        .index("normalizedWord")
        .get(word.normalizedWord);

      if (!existing) {
        await wordStore.add(word);
        await tombstoneStore.delete(word.normalizedWord);
        added++;
        dirtyIds.push(word.id);
      } else if (new Date(word.updatedAt) > new Date(existing.updatedAt)) {
        await wordStore.put({ ...word, id: existing.id });
        await tombstoneStore.delete(word.normalizedWord);
        updated++;
        dirtyIds.push(existing.id);
      } else {
        skipped++;
      }
      await tx.done;
    }

    for (const id of dirtyIds) markWordDirty(id);
    return { added, updated, skipped };
  },

  async getAllTags() {
    const db = await getDB();
    const all = await db.getAll(STORE_NAME);
    const tagSet = new Set<string>();
    for (const w of all) {
      for (const tag of w.tags ?? []) {
        if (tag) tagSet.add(tag);
      }
    }
    return Array.from(tagSet).sort();
  },

  async getWrongWords() {
    const db = await getDB();
    const all = await db.getAll(STORE_NAME);
    return all
      .filter((w) => w.wrongCount > 0)
      .sort((a, b) => b.wrongCount - a.wrongCount);
  },

  async getTodayReviewedCount() {
    const db = await getDB();
    const all = await db.getAll(STORE_NAME);
    // 本地日界口径（lib/date.ts）：东八区 08:00 前不再把昨天算成今天
    const today = toLocalDateKey(new Date());
    return all.filter((w) => dateKeyFromIso(w.lastReviewedAt) === today).length;
  },

  // ─────────────────────────────────────────────────────────
  // 复习事件（append-only 日志：统计/未来 FSRS/同步的事实来源）
  // ─────────────────────────────────────────────────────────

  async addReviewEvent(event) {
    const db = await getDB();
    await db.add(EVENT_STORE, event);
    markEventDirty(event.id);
  },

  /** reviewedAt 升序（索引顺序）；同毫秒按主键稳定排序 */
  async getReviewEvents() {
    const db = await getDB();
    return db.getAllFromIndex(EVENT_STORE, "reviewedAt");
  },

  /** 返回 reviewedAt >= sinceIso 的事件（升序，含边界） */
  async getReviewEventsSince(sinceIso) {
    const db = await getDB();
    return db.getAllFromIndex(
      EVENT_STORE,
      "reviewedAt",
      IDBKeyRange.lowerBound(sinceIso)
    );
  },

  async countReviewEvents() {
    const db = await getDB();
    return db.count(EVENT_STORE);
  },

  // ─────────────────────────────────────────────────────────
  // 收词箱（先落盘，再调 AI 补全）
  // ─────────────────────────────────────────────────────────

  async getCaptureItems() {
    const db = await getDB();
    const all = await db.getAll(CAPTURE_STORE);
    // 新收的排前面；同一毫秒时用 id 兜底
    all.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
      return a.id < b.id ? 1 : -1;
    });
    return all;
  },

  async getCaptureItemById(id) {
    const db = await getDB();
    return db.get(CAPTURE_STORE, id);
  },

  async addCaptureItem(item) {
    const db = await getDB();
    const tx = db.transaction(CAPTURE_STORE, "readwrite");
    await tx.store.add(item);
    await tx.done;
    markCaptureDirty(item.id);
  },

  async updateCaptureItem(id, patch) {
    const db = await getDB();
    const tx = db.transaction(CAPTURE_STORE, "readwrite");
    const existing = await tx.store.get(id);
    if (!existing) {
      abortTransaction(tx);
      throw new Error("NOT_FOUND");
    }
    const updated: CaptureItem = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    await tx.store.put(updated);
    await tx.done;
    markCaptureDirty(existing.id);
    return updated;
  },

  async deleteCaptureItem(id) {
    const db = await getDB();
    await db.delete(CAPTURE_STORE, id);
    markCaptureDirty(id);
  },

  async countCaptureItems(status) {
    const db = await getDB();
    if (status) {
      return db.countFromIndex(CAPTURE_STORE, "status", status);
    }
    return db.count(CAPTURE_STORE);
  },

  // ─────────────────────────────────────────────────────────
  // 备份快照（导入/恢复前自动创建，本地最多保留 5 份）
  // ─────────────────────────────────────────────────────────

  async createSnapshot(label, settings = null) {
    return writeSnapshot(label, settings ?? null);
  },

  async getSnapshots() {
    const db = await getDB();
    const all = await db.getAll(SNAPSHOT_STORE);
    all.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
      return a.id < b.id ? 1 : -1;
    });
    return all;
  },

  async getSnapshotById(id) {
    return readSnapshot(id);
  },

  async deleteSnapshot(id) {
    const db = await getDB();
    await db.delete(SNAPSHOT_STORE, id);
  },

  async restoreSnapshot(id) {
    const snapshot = await readSnapshot(id);
    if (!snapshot) throw new Error("NOT_FOUND");

    const words = Array.isArray(snapshot.words) ? snapshot.words : [];

    // 1) 先为当前状态自动生成 "restore:before" 快照；失败则整体中止，不改 words
    // 注意：数据层无权读取 localStorage 设置，这里 settings 传 null；
    // 需要保留设置时由设置页显式调用 createSnapshot(label, settings)。
    await writeSnapshot("restore:before", null);

    // 2) 一个事务内整体替换 words，避免中途失败留下半套数据；
    //    同时清空墓碑（恢复后的词条不应被旧墓碑再删掉）
    const db = await getDB();
    const tx = db.transaction([STORE_NAME, TOMBSTONE_STORE], "readwrite");
    const wordStore = tx.objectStore(STORE_NAME);
    await wordStore.clear();
    for (const word of words) {
      await wordStore.add(word);
    }
    await tx.objectStore(TOMBSTONE_STORE).clear();
    await tx.done;

    // 恢复属于整库级改动：下次同步做 full push
    markFullSyncNeeded();

    return { restored: words.length };
  },

  async getLatestSnapshot() {
    const db = await getDB();
    const all = await db.getAll(SNAPSHOT_STORE);
    if (all.length === 0) return undefined;
    all.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
      return a.id < b.id ? 1 : -1;
    });
    return all[0];
  },

  // ─────────────────────────────────────────────────────────
  // 多端同步（只由 lib/sync/engine.ts 调用；这些方法**不打 dirty 标记**，
  // 否则刚拉下来的远程数据会被立刻推回去形成回环）
  // ─────────────────────────────────────────────────────────

  async getSyncSnapshot() {
    const db = await getDB();
    const tx = db.transaction([
      STORE_NAME,
      EVENT_STORE,
      CAPTURE_STORE,
      TOMBSTONE_STORE,
    ]);
    const [words, events, captureInbox, tombstones] = await Promise.all([
      tx.objectStore(STORE_NAME).getAll(),
      tx.objectStore(EVENT_STORE).getAll(),
      tx.objectStore(CAPTURE_STORE).getAll(),
      tx.objectStore(TOMBSTONE_STORE).getAll(),
    ]);
    await tx.done;
    const snapshot: LocalSyncSnapshot = { words, events, captureInbox, tombstones };
    return snapshot;
  },

  async getTombstones() {
    const db = await getDB();
    return db.getAll(TOMBSTONE_STORE);
  },

  async applySyncRemote(state, idMap) {
    const db = await getDB();
    const tx = db.transaction(
      [STORE_NAME, EVENT_STORE, CAPTURE_STORE, TOMBSTONE_STORE],
      "readwrite"
    );
    const wordStore = tx.objectStore(STORE_NAME);
    const eventStore = tx.objectStore(EVENT_STORE);
    const captureStore = tx.objectStore(CAPTURE_STORE);
    const tombstoneStore = tx.objectStore(TOMBSTONE_STORE);

    // 在同一个事务里读本地 → 计划 → 批量写入，避免 apply 过程中被别的写操作插入
    const [words, events, captureInbox, tombstones] = await Promise.all([
      wordStore.getAll(),
      eventStore.getAll(),
      captureStore.getAll(),
      tombstoneStore.getAll(),
    ]);
    const plan = planSyncApply(
      { words, events, captureInbox, tombstones },
      state,
      idMap
    );

    for (const id of plan.wordIdsToDelete) await wordStore.delete(id);
    for (const word of plan.words) await wordStore.put(word);
    for (const event of plan.events) await eventStore.put(event);
    for (const item of plan.captureInbox) await captureStore.put(item);
    for (const tombstone of plan.tombstones) {
      await tombstoneStore.put(tombstone);
    }
    await tx.done;

    // 计数包含删除/事件/收词/墓碑：否则「别的设备删了词」这类变更不会触发页面刷新
    return {
      applied:
        plan.words.length +
        plan.wordIdsToDelete.length +
        plan.events.length +
        plan.captureInbox.length +
        plan.tombstones.length,
    };
  },

  async applyIdMap(idMap) {
    const entries = Object.entries(idMap).filter(
      ([from, to]) => Boolean(from) && Boolean(to) && from !== to
    );
    if (entries.length === 0) return 0;

    const db = await getDB();
    const tx = db.transaction([STORE_NAME, EVENT_STORE, CAPTURE_STORE], "readwrite");
    const wordStore = tx.objectStore(STORE_NAME);
    const eventStore = tx.objectStore(EVENT_STORE);
    const captureStore = tx.objectStore(CAPTURE_STORE);

    const [words, events, captureInbox] = await Promise.all([
      wordStore.getAll(),
      eventStore.getAll(),
      captureStore.getAll(),
    ]);
    const plan = planIdMapApply(
      { words, events, captureInbox, tombstones: [] },
      Object.fromEntries(entries)
    );

    for (const id of plan.wordIdsToDelete) await wordStore.delete(id);
    for (const word of plan.words) await wordStore.put(word);
    for (const event of plan.events) await eventStore.put(event);
    for (const item of plan.captureInbox) await captureStore.put(item);
    await tx.done;

    return entries.length;
  },

  async clearTombstone(normalizedWord) {
    const db = await getDB();
    await db.delete(TOMBSTONE_STORE, normalizedWord);
  },
};
