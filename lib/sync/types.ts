import type { CaptureItem, ReviewEvent, WordEntry } from "@/lib/types";

/**
 * 多端同步（服务端词库）的共享类型与 API 契约。
 *
 * 设计要点：
 * - 服务端以 normalizedWord 去重、按 updatedAt 做 Last-Write-Wins；
 * - 词条 id 以服务端为准：客户端推送新词时若与别的设备同词冲突，
 *   服务端返回 idMap（本地 id → 服务端 canonical id），客户端应用后再统一；
 * - 复习事件 append-only（按 id 去重，reviewedAt 新者胜）；
 * - 删除用墓碑（normalizedWord + deletedAt），避免"删了又被别的设备推回来"；
 * - 客户端本地仍以 IndexedDB 为主（离线可用），同步只是增量复制。
 */

export interface SyncTombstone {
  normalizedWord: string;
  deletedAt: string;
}

/** 服务端全量状态（GET /api/sync/state 返回） */
export interface SyncState {
  revision: number;
  updatedAt: string;
  words: WordEntry[];
  events: ReviewEvent[];
  captureInbox: CaptureItem[];
  tombstones: SyncTombstone[];
}

export interface SyncPullResponse {
  revision: number;
  updatedAt: string;
  /** true = 与客户端 since 相同，没有变化；此时不返回数据 */
  unchanged: boolean;
  words?: WordEntry[];
  events?: ReviewEvent[];
  captureInbox?: CaptureItem[];
  tombstones?: SyncTombstone[];
}

export interface SyncPushRequest {
  baseRevision?: number;
  /** true = 用全部本地数据推送（首次同步 / 导入备份后） */
  full?: boolean;
  words?: WordEntry[];
  events?: ReviewEvent[];
  captureInbox?: CaptureItem[];
  tombstones?: SyncTombstone[];
}

export interface SyncPushResponse {
  revision: number;
  /** 服务端数据是否发生变化（决定是否需要再拉一次） */
  changed: boolean;
  /** 本地词 id → 服务端 canonical id */
  idMap: Record<string, string>;
  serverTime: string;
}

/** 客户端从 IndexedDB 汇总出的本地全量快照（仅同步引擎使用） */
export interface LocalSyncSnapshot {
  words: WordEntry[];
  events: ReviewEvent[];
  captureInbox: CaptureItem[];
  tombstones: SyncTombstone[];
}

export const SYNC_ENDPOINTS = {
  state: "/api/sync/state",
  push: "/api/sync/push",
  events: "/api/sync/events",
} as const;

/** 同步后通知页面刷新的全局事件名 */
export const SYNC_APPLIED_EVENT = "vocab:sync-applied";

export type SyncStatusState =
  | "idle"
  | "syncing"
  | "synced"
  | "offline"
  | "error"
  | "unauthorized";

export interface SyncStatus {
  state: SyncStatusState;
  revision: number | null;
  lastSyncedAt: string | null;
  error: string | null;
  /** 本地还有未推送的改动 */
  pending: boolean;
  /** 最近一次同步拉到的服务端变更条数（词） */
  lastApplied: number;
}
