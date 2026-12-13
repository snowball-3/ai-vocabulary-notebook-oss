import type {
  BackupSettings,
  CaptureItem,
  ReviewEvent,
  ReviewResult,
  WordEntry,
} from "@/lib/types";
import type {
  LocalSyncSnapshot,
  SyncState,
  SyncTombstone,
} from "@/lib/sync/types";

export interface BackupSnapshot {
  id: string;
  /** 例如 "import:before" / "restore:before" / "manual" */
  label: string;
  createdAt: string;
  wordCount: number;
  words: WordEntry[];
  settings: BackupSettings | null;
}

export interface ImportResult {
  added: number;
  updated: number;
  skipped: number;
  failed: { index: number; word?: string; reason: string }[];
}

/**
 * 存储抽象：页面只依赖此接口，具体实现（IndexedDB / 未来服务端）可替换。
 *
 * 注意：新增方法必须同时实现于 lib/storage/indexeddb.ts，
 * 且保持「页面用例」粒度，不要把 SQL/事务细节泄漏给 UI。
 */
export interface WordStorage {
  // ── 词条 ──
  getAllWords(): Promise<WordEntry[]>;
  getWordById(id: string): Promise<WordEntry | undefined>;
  getWordByNormalizedWord(normalizedWord: string): Promise<WordEntry | undefined>;
  addWord(word: WordEntry): Promise<void>;
  /** 更新词条；若 patch.word 变化，实现必须同步重算 normalizedWord 并做唯一性检查（冲突抛 DUPLICATE） */
  updateWord(id: string, patch: Partial<WordEntry>): Promise<void>;
  deleteWord(id: string): Promise<void>;
  searchWords(query: string): Promise<WordEntry[]>;
  getDueWords(now?: Date): Promise<WordEntry[]>;
  /**
   * 记录一次复习：更新词条状态，并**在同一事务内追加一条 ReviewEvent**。
   * 事件是 append-only 的统计事实，不允许修改或删除已有事件。
   */
  updateReview(id: string, result: ReviewResult): Promise<WordEntry>;
  exportWords(): Promise<WordEntry[]>;
  importWords(words: WordEntry[]): Promise<{ added: number; updated: number; skipped: number }>;
  getAllTags(): Promise<string[]>;
  getWrongWords(): Promise<WordEntry[]>;
  getTodayReviewedCount(): Promise<number>;

  // ── 复习事件（append-only，按 reviewedAt 升序返回） ──
  addReviewEvent(event: ReviewEvent): Promise<void>;
  getReviewEvents(): Promise<ReviewEvent[]>;
  getReviewEventsSince(sinceIso: string): Promise<ReviewEvent[]>;
  countReviewEvents(): Promise<number>;

  // ── 收词箱 ──
  getCaptureItems(): Promise<CaptureItem[]>;
  getCaptureItemById(id: string): Promise<CaptureItem | undefined>;
  addCaptureItem(item: CaptureItem): Promise<void>;
  updateCaptureItem(id: string, patch: Partial<CaptureItem>): Promise<CaptureItem>;
  deleteCaptureItem(id: string): Promise<void>;
  countCaptureItems(status?: CaptureItem["status"]): Promise<number>;

  // ── 备份快照（导入/恢复前自动创建，保留最近 5 份；UI 展示的完整数据只存在本地） ──
  createSnapshot(label: string, settings?: BackupSettings | null): Promise<BackupSnapshot>;
  getSnapshots(): Promise<BackupSnapshot[]>;
  getSnapshotById(id: string): Promise<BackupSnapshot | undefined>;
  deleteSnapshot(id: string): Promise<void>;
  /** 用快照恢复词库：先为当前状态自动生成 before-restore 快照，再整体替换 words；返回恢复条数 */
  restoreSnapshot(id: string): Promise<{ restored: number }>;
  getLatestSnapshot(): Promise<BackupSnapshot | undefined>;

  // ── 多端同步（本地 ↔ 服务端；同步引擎只依赖这些方法） ──
  /** 本地全量快照（词条 / 复习事件 / 收词箱 / 墓碑），用于 full push */
  getSyncSnapshot(): Promise<LocalSyncSnapshot>;
  getTombstones(): Promise<SyncTombstone[]>;
  /**
   * 应用服务端状态：单事务内批量 upsert/delete，按 updatedAt / 墓碑 LWW。
   * **不得打 dirty 标记**（否则会把刚拉下来的数据再推回去）。
   */
  applySyncRemote(
    state: SyncState,
    idMap: Record<string, string>
  ): Promise<{ applied: number }>;
  /** 应用服务端返回的 idMap（本地 id → canonical id），返回改写的词条数 */
  applyIdMap(idMap: Record<string, string>): Promise<number>;
  /** 删除某个词的墓碑（新增/改名后清理，避免误删） */
  clearTombstone(normalizedWord: string): Promise<void>;
}
