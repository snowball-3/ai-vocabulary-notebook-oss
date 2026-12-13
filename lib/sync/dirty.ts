/**
 * 同步脏标记（dirty）：
 *
 * 业务写操作（词条/复习事件/收词箱/墓碑）在 IndexedDB 层结束后打上标记，
 * 同步引擎据此只推送增量；localStorage 里保留一个 pending 标记，
 * 页面刷新后内存 Set 丢了，引擎启动时改做一次 full push。
 *
 * 设计约束：本模块不访问 IndexedDB，只做内存 + localStorage 记账，
 * 因此可以被 storage 层直接 import（无循环依赖）。
 */

const PENDING_KEY = "ai-vocab-sync-pending";

interface DirtySets {
  words: Set<string>;
  events: Set<string>;
  capture: Set<string>;
  tombstones: Set<string>;
}

export interface DirtySnapshot {
  words: string[];
  events: string[];
  capture: string[];
  tombstones: string[];
  /** true = 需要整库推送（首次同步 / 导入备份 / 页面刷新后丢失增量明细） */
  full: boolean;
}

const sets: DirtySets = {
  words: new Set<string>(),
  events: new Set<string>(),
  capture: new Set<string>(),
  tombstones: new Set<string>(),
};

let full = false;
const listeners = new Set<() => void>();

function hasChanges(): boolean {
  return (
    full ||
    sets.words.size > 0 ||
    sets.events.size > 0 ||
    sets.capture.size > 0 ||
    sets.tombstones.size > 0
  );
}

function persistPendingFlag(): void {
  if (typeof window === "undefined") return;
  try {
    if (hasChanges()) localStorage.setItem(PENDING_KEY, "1");
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // localStorage 不可用（隐私模式等）时只影响刷新后的 full push 判定
  }
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 单个订阅者异常不影响其它订阅者
    }
  }
}

export function markWordDirty(id: string): void {
  if (!id) return;
  sets.words.add(id);
  persistPendingFlag();
  notify();
}

export function markEventDirty(id: string): void {
  if (!id) return;
  sets.events.add(id);
  persistPendingFlag();
  notify();
}

export function markCaptureDirty(id: string): void {
  if (!id) return;
  sets.capture.add(id);
  persistPendingFlag();
  notify();
}

export function markTombstoneDirty(normalizedWord: string): void {
  if (!normalizedWord) return;
  sets.tombstones.add(normalizedWord);
  persistPendingFlag();
  notify();
}

/** 备份导入 / 快照恢复等整库级改动：下次同步直接 full push */
export function markFullSyncNeeded(): void {
  full = true;
  persistPendingFlag();
  notify();
}

export function getDirtySnapshot(): DirtySnapshot {
  return {
    words: [...sets.words],
    events: [...sets.events],
    capture: [...sets.capture],
    tombstones: [...sets.tombstones],
    full,
  };
}

export function isDirty(): boolean {
  return hasChanges();
}

/** 页面刷新后 localStorage 里是否仍有未推送标记（内存 Set 已丢失，需要 full push） */
export function hasPersistedPending(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(PENDING_KEY) === "1";
  } catch {
    return false;
  }
}

/** 给状态 UI 用：内存有改动或刷新前留下 pending */
export function isSyncPending(): boolean {
  return hasPersistedPending() || isDirty();
}

/**
 * 推送成功后清理「已推送」的标记：只删除本次快照里的 id，
 * 同步期间新产生的标记会保留下来，下一轮继续推送。
 */
export function clearDirty(pushed: {
  words?: string[];
  events?: string[];
  capture?: string[];
  tombstones?: string[];
}): void {
  for (const id of pushed.words ?? []) sets.words.delete(id);
  for (const id of pushed.events ?? []) sets.events.delete(id);
  for (const id of pushed.capture ?? []) sets.capture.delete(id);
  for (const key of pushed.tombstones ?? []) sets.tombstones.delete(key);
  // full push 覆盖了推送时快照里的全部数据；之后的新改动走增量
  full = false;
  persistPendingFlag();
  notify();
}

export function subscribeDirty(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
