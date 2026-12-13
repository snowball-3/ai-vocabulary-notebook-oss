import { storage } from "@/lib/storage/indexeddb";
import type {
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  SyncState,
} from "@/lib/sync/types";
import { SYNC_APPLIED_EVENT, SYNC_ENDPOINTS } from "@/lib/sync/types";
import { ensureMeta, readMeta, updateMeta } from "@/lib/sync/meta";
import {
  clearDirty,
  getDirtySnapshot,
  hasPersistedPending,
  isSyncPending,
  subscribeDirty,
  type DirtySnapshot,
} from "@/lib/sync/dirty";
import { getSyncStatus, setSyncStatus } from "@/lib/sync/status";

/**
 * 同步引擎（单例）：IndexedDB（本地权威可离线） ↔ /api/sync/*（服务端副本）。
 *
 * 一轮同步：pull → apply → push（full 或增量）→ apply idMap → 再 pull。
 * 自动触发：挂载时一次、SSE 收到新 revision、8s 轮询（仅页面可见）、
 * online / visibilitychange / focus、本地改动 debounce 1.2s。
 *
 * 失败策略：401 停止自动重试（等登录跳转）；404/503/网络错误只把状态置 error，
 * 轮询继续，服务器升级/恢复后自动回到 synced，不影响应用其它功能。
 */

const POLL_INTERVAL_MS = 8_000;
const PULL_TIMEOUT_MS = 15_000;
const PUSH_TIMEOUT_MS = 30_000;
const DIRTY_DEBOUNCE_MS = 1_200;
const SSE_RECONNECT_BASE_MS = 5_000;
const SSE_RECONNECT_MAX_MS = 60_000;

class SyncUnauthorizedError extends Error {}
class SyncUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`UNAVAILABLE_${status}`);
  }
}
class SyncNetworkError extends Error {}
class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    message?: string
  ) {
    super(message ?? `HTTP_${status}`);
  }
}

let started = false;
let unauthorized = false;
let inFlight: Promise<void> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let dirtyDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let sse: EventSource | null = null;
let sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let sseAttempt = 0;
let unsubscribeDirty: (() => void) | null = null;

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function isVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<T> {
  const controller =
    typeof AbortController === "undefined" ? null : new AbortController();
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      cache: "no-store",
      credentials: "same-origin",
      signal: controller?.signal,
    });
  } catch {
    throw new SyncNetworkError();
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (response.status === 401) throw new SyncUnauthorizedError();
  if (response.status === 404 || response.status === 503) {
    throw new SyncUnavailableError(response.status);
  }
  if (!response.ok) {
    // 4xx/5xx 尽量带上服务端给的中文提示（服务端不返回内部路径）
    let serverMessage = "";
    try {
      const body: unknown = await response.json();
      const message = (body as { error?: { message?: unknown } } | null)?.error
        ?.message;
      if (typeof message === "string") serverMessage = message.slice(0, 120);
    } catch {
      // 非 JSON 错误体：用状态码兜底
    }
    throw new SyncHttpError(response.status, serverMessage || undefined);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new SyncNetworkError();
  }
}

function toSyncState(pull: SyncPullResponse): SyncState {
  return {
    revision: pull.revision,
    updatedAt: pull.updatedAt,
    words: pull.words ?? [],
    events: pull.events ?? [],
    captureInbox: pull.captureInbox ?? [],
    tombstones: pull.tombstones ?? [],
  };
}

/** 按 dirty 快照汇总增量推送内容（读取当前本地库，已删除的条目自动跳过） */
async function collectDirtyPayload(dirty: DirtySnapshot): Promise<SyncPushRequest> {
  const wordIds = new Set(dirty.words);
  const eventIds = new Set(dirty.events);
  const captureIds = new Set(dirty.capture);
  const tombstoneKeys = new Set(dirty.tombstones);

  const [words, events, captureInbox, tombstones] = await Promise.all([
    wordIds.size > 0
      ? storage.getAllWords().then((list) => list.filter((word) => wordIds.has(word.id)))
      : Promise.resolve([]),
    eventIds.size > 0
      ? storage
          .getReviewEvents()
          .then((list) => list.filter((event) => eventIds.has(event.id)))
      : Promise.resolve([]),
    captureIds.size > 0
      ? storage
          .getCaptureItems()
          .then((list) => list.filter((item) => captureIds.has(item.id)))
      : Promise.resolve([]),
    tombstoneKeys.size > 0
      ? storage
          .getTombstones()
          .then((list) =>
            list.filter((tombstone) => tombstoneKeys.has(tombstone.normalizedWord))
          )
      : Promise.resolve([]),
  ]);

  return { words, events, captureInbox, tombstones };
}

async function runSync(): Promise<void> {
  if (unauthorized) return;

  if (!isOnline()) {
    setSyncStatus({ state: "offline", error: null, pending: isSyncPending() });
    return;
  }

  setSyncStatus({ state: "syncing", error: null, pending: isSyncPending() });

  let applied = 0;
  let remapped = 0;
  let revision: number | null = null;

  try {
    const meta = ensureMeta();
    const baseRevision = meta.lastRevision ?? 0;
    const persistedPending = hasPersistedPending();
    const dirtyBefore = getDirtySnapshot();
    // 首次同步 / 刷新后丢失增量明细 / 整库级改动 → full push。
    // 用 lastSyncedAt 判断"从未同步过"，避免服务端 revision 一直是 0 时每轮都 full push。
    let mustFull = !meta.lastSyncedAt || persistedPending || dirtyBefore.full;

    // 1) 先拉：拿到别的设备的改动
    const pull = await requestJson<SyncPullResponse>(
      `${SYNC_ENDPOINTS.state}?since=${baseRevision}`,
      { method: "GET" },
      PULL_TIMEOUT_MS
    );
    revision = pull.revision;
    if (!pull.unchanged) {
      const result = await storage.applySyncRemote(toSyncState(pull), {});
      applied += result.applied;
    }

    // 服务端 revision 比本地记录的还小 = 服务端数据被重置/从旧备份恢复过；
    // 此时必须把本地全量重新推上去，否则服务器会一直落后于客户端。
    if (baseRevision > 0 && pull.revision < baseRevision) {
      mustFull = true;
    }

    // 2) 再推：本地全量或增量
    const hasIncremental =
      dirtyBefore.words.length +
        dirtyBefore.events.length +
        dirtyBefore.capture.length +
        dirtyBefore.tombstones.length >
      0;

    if (mustFull || hasIncremental) {
      let payload: SyncPushRequest;
      if (mustFull) {
        const snapshot = await storage.getSyncSnapshot();
        payload = {
          baseRevision,
          full: true,
          words: snapshot.words,
          events: snapshot.events,
          captureInbox: snapshot.captureInbox,
          tombstones: snapshot.tombstones,
        };
      } else {
        payload = { baseRevision, ...(await collectDirtyPayload(dirtyBefore)) };
      }

      const push = await requestJson<SyncPushResponse>(
        SYNC_ENDPOINTS.push,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        PUSH_TIMEOUT_MS
      );
      revision = push.revision;

      const idMap = push.idMap ?? {};
      if (Object.keys(idMap).length > 0) {
        remapped = await storage.applyIdMap(idMap);
      }

      // 只清理「本次已推送」的标记；同步期间的新改动留给下一轮
      clearDirty({
        words: (payload.words ?? []).map((word) => word.id),
        events: (payload.events ?? []).map((event) => event.id),
        capture: (payload.captureInbox ?? []).map((item) => item.id),
        tombstones: (payload.tombstones ?? []).map((t) => t.normalizedWord),
      });

      // 已被服务端接受的墓碑不需要留在本地（避免无限累积）
      for (const tombstone of payload.tombstones ?? []) {
        try {
          await storage.clearTombstone(tombstone.normalizedWord);
        } catch {
          // 墓碑清理失败不影响同步结果
        }
      }

      // 3) 再拉一次：收取 push 合并后的 canonical 状态（含 idMap 后的词条）
      const second = await requestJson<SyncPullResponse>(
        `${SYNC_ENDPOINTS.state}?since=${push.revision}`,
        { method: "GET" },
        PULL_TIMEOUT_MS
      );
      if (!second.unchanged) {
        const result = await storage.applySyncRemote(toSyncState(second), {});
        applied += result.applied;
        revision = Math.max(revision ?? 0, second.revision);
      }
    }

    const lastSyncedAt = new Date().toISOString();
    const finalRevision = revision ?? baseRevision;
    updateMeta({ ...ensureMeta(), lastRevision: finalRevision, lastSyncedAt });
    setSyncStatus({
      state: "synced",
      revision: finalRevision,
      lastSyncedAt,
      error: null,
      pending: isSyncPending(),
      lastApplied: applied,
    });

    if ((applied > 0 || remapped > 0) && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(SYNC_APPLIED_EVENT, {
          detail: { revision: finalRevision, applied },
        })
      );
    }
  } catch (error) {
    handleSyncError(error);
  }
}

function handleSyncError(error: unknown): void {
  const pending = isSyncPending();

  if (error instanceof SyncUnauthorizedError) {
    unauthorized = true;
    setSyncStatus({
      state: "unauthorized",
      error: "登录已失效，请重新登录后继续同步",
      pending,
    });
    closeSse();
    return;
  }

  if (!isOnline()) {
    setSyncStatus({ state: "offline", error: null, pending });
    return;
  }

  if (error instanceof SyncUnavailableError) {
    setSyncStatus({
      state: "error",
      error:
        error.status === 404
          ? "同步服务暂不可用（服务器可能还未升级），稍后自动重试"
          : "同步服务暂时不可用，稍后自动重试",
      pending,
    });
    return;
  }

  if (error instanceof SyncNetworkError) {
    setSyncStatus({ state: "error", error: "网络异常，稍后自动重试", pending });
    return;
  }

  if (error instanceof SyncHttpError) {
    const hasServerMessage =
      error.message.length > 0 && !error.message.startsWith("HTTP_");
    const label = hasServerMessage ? error.message : `HTTP ${error.status}`;
    // 400 / 413 = 数据被服务端拒绝，自动重试没有意义，交给用户处理
    const rejected = error.status === 400 || error.status === 413;
    setSyncStatus({
      state: "error",
      error: rejected
        ? `同步被服务端拒绝：${label}`
        : `同步失败（${label}），稍后自动重试`,
      pending,
    });
    return;
  }

  setSyncStatus({ state: "error", error: "同步失败，稍后自动重试", pending });
}

function closeSse(): void {
  if (!sse) return;
  try {
    sse.close();
  } catch {
    // 忽略关闭异常
  }
  sse = null;
}

function scheduleSseReconnect(): void {
  if (!started || unauthorized) return;
  if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
  const delay = Math.min(
    SSE_RECONNECT_MAX_MS,
    SSE_RECONNECT_BASE_MS * 2 ** Math.min(sseAttempt, 4)
  );
  sseAttempt += 1;
  sseReconnectTimer = setTimeout(() => {
    sseReconnectTimer = null;
    openSse();
  }, delay);
}

/** 从 SSE data 里解析 revision（兼容字符串/对象两种情况） */
function parseRevisionFromData(data: unknown): number | null {
  if (typeof data !== "string" || !data) return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { revision?: unknown }).revision === "number"
    ) {
      return (parsed as { revision: number }).revision;
    }
  } catch {
    // 心跳 / 非 JSON 消息忽略
  }
  return null;
}

function openSse(): void {
  if (!started || unauthorized) return;
  if (typeof window === "undefined" || typeof EventSource === "undefined") return;
  closeSse();
  try {
    sse = new EventSource(SYNC_ENDPOINTS.events);
  } catch {
    scheduleSseReconnect();
    return;
  }

  sse.onopen = () => {
    sseAttempt = 0;
  };

  const onRevision = (event: MessageEvent) => {
    if (unauthorized) return;
    const revision = parseRevisionFromData(event.data);
    const known = getSyncStatus().revision ?? readMeta()?.lastRevision ?? 0;
    if (revision === null || revision > known) void syncNow();
  };

  // 服务端发的是命名事件 `event: revision`，onmessage 收不到；
  // 同时保留无名消息解析，兼容未来格式/中间层改写。
  sse.addEventListener("revision", onRevision as EventListener);
  sse.onmessage = onRevision;

  sse.onerror = () => {
    closeSse();
    scheduleSseReconnect();
  };
}

function handleOnline(): void {
  if (!unauthorized) void syncNow();
}

function handleFocus(): void {
  if (!unauthorized) void syncNow();
}

function handleVisibilityChange(): void {
  if (typeof document === "undefined" || document.visibilityState !== "visible") {
    return;
  }
  // 后台时 SSE 可能被浏览器断开，回到前台重连一次；轮询继续兜底
  if (!sse && !sseReconnectTimer) openSse();
  if (!unauthorized) void syncNow();
}

function handleDirtyChange(): void {
  setSyncStatus({ pending: isSyncPending() });
  if (!started || unauthorized) return;
  if (dirtyDebounceTimer) clearTimeout(dirtyDebounceTimer);
  dirtyDebounceTimer = setTimeout(() => {
    dirtyDebounceTimer = null;
    void syncNow();
  }, DIRTY_DEBOUNCE_MS);
}

/** 手动/自动同步入口：并发保护，重复调用复用同一轮 */
export function syncNow(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      await runSync();
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** 由 SyncProvider 在挂载时调用（幂等） */
export function startSyncEngine(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  unauthorized = false;

  window.addEventListener("online", handleOnline);
  window.addEventListener("focus", handleFocus);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  unsubscribeDirty = subscribeDirty(handleDirtyChange);

  setSyncStatus({ pending: isSyncPending() });

  pollTimer = setInterval(() => {
    if (!started || unauthorized) return;
    if (!isVisible()) return;
    void syncNow();
  }, POLL_INTERVAL_MS);

  openSse();
  void syncNow();
}

/** 由 SyncProvider 在卸载时调用 */
export function stopSyncEngine(): void {
  started = false;

  if (typeof window !== "undefined") {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("focus", handleFocus);
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  }

  if (pollTimer) clearInterval(pollTimer);
  if (dirtyDebounceTimer) clearTimeout(dirtyDebounceTimer);
  if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
  pollTimer = null;
  dirtyDebounceTimer = null;
  sseReconnectTimer = null;

  unsubscribeDirty?.();
  unsubscribeDirty = null;
  closeSse();
}

/** 设置页「重新登录」后由同一会话恢复自动同步（可选） */
export function resumeSyncAfterLogin(): void {
  unauthorized = false;
  void syncNow();
  openSse();
}
