import { randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SyncState } from "@/lib/sync/types";

/**
 * 服务端词库存储：单 JSON 文件（单用户单进程）。
 *
 * - 位置：VOCAB_DATA_DIR（production 缺省 /var/lib/ai-vocabulary，开发缺省 <cwd>/.data）
 * - 文件：sync-store.json，mode 0600（POSIX）
 * - 写入：同目录 tmp + rename 原子替换；所有写入串行排队（读-改-写不交错）
 * - 损坏：加载抛错且绝不覆盖原文件（避免把用户数据洗掉）
 *
 * 本模块只依赖 node 内置模块与 type-only 契约，便于 Node 直接测试。
 */

export const SYNC_STORE_FILENAME = "sync-store.json";
export const SYNC_STORE_VERSION = 1;

export type SyncStoreErrorCode = "CORRUPT" | "IO";

export class SyncStoreError extends Error {
  readonly code: SyncStoreErrorCode;

  constructor(code: SyncStoreErrorCode, message: string) {
    super(message);
    this.name = "SyncStoreError";
    this.code = code;
  }
}

/** 数据目录（运维需保证服务用户对该目录有读写权限） */
export function getSyncDataDir(): string {
  const configured = process.env.VOCAB_DATA_DIR?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") return "/var/lib/ai-vocabulary";
  return join(process.cwd(), ".data");
}

export function getSyncStorePath(): string {
  return join(getSyncDataDir(), SYNC_STORE_FILENAME);
}

interface SyncStoreFile extends SyncState {
  version: number;
}

/** path → 已加载状态；按路径缓存，测试可切换目录 */
const stateByPath = new Map<string, SyncState>();
const loadPromisesByPath = new Map<string, Promise<SyncState>>();

/** 所有写操作共用的串行队列 */
let updateQueue: Promise<unknown> = Promise.resolve();

/** 仅测试使用：清空内存缓存与队列 */
export function __resetSyncStoreForTests(): void {
  stateByPath.clear();
  loadPromisesByPath.clear();
  updateQueue = Promise.resolve();
}

function emptyState(): SyncState {
  return {
    revision: 0,
    updatedAt: new Date(0).toISOString(),
    words: [],
    events: [],
    captureInbox: [],
    tombstones: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidIso(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !Number.isNaN(Date.parse(value))
  );
}

function corrupt(message: string): never {
  throw new SyncStoreError("CORRUPT", message);
}

/** 加载时的结构校验：宁可 500 也不要把坏文件当空库覆盖 */
function validateStoreFile(raw: unknown): SyncStoreFile {
  if (!isRecord(raw)) corrupt("同步数据文件格式错误");
  if (raw.version !== SYNC_STORE_VERSION) corrupt("同步数据文件版本不兼容");
  if (
    typeof raw.revision !== "number" ||
    !Number.isInteger(raw.revision) ||
    raw.revision < 0
  ) {
    corrupt("同步数据 revision 无效");
  }
  if (!isValidIso(raw.updatedAt)) corrupt("同步数据 updatedAt 无效");

  const words = raw.words;
  const events = raw.events;
  const captureInbox = raw.captureInbox;
  const tombstones = raw.tombstones;
  if (!Array.isArray(words)) corrupt("同步数据 words 无效");
  if (!Array.isArray(events)) corrupt("同步数据 events 无效");
  if (!Array.isArray(captureInbox)) corrupt("同步数据 captureInbox 无效");
  if (!Array.isArray(tombstones)) corrupt("同步数据 tombstones 无效");

  for (const word of words) {
    if (
      !isRecord(word) ||
      typeof word.id !== "string" ||
      typeof word.normalizedWord !== "string" ||
      !isValidIso(word.updatedAt)
    ) {
      corrupt("同步数据 words 条目无效");
    }
  }
  for (const event of events) {
    if (
      !isRecord(event) ||
      typeof event.id !== "string" ||
      typeof event.wordId !== "string" ||
      !isValidIso(event.reviewedAt)
    ) {
      corrupt("同步数据 events 条目无效");
    }
  }
  for (const item of captureInbox) {
    if (!isRecord(item) || typeof item.id !== "string" || !isValidIso(item.updatedAt)) {
      corrupt("同步数据 captureInbox 条目无效");
    }
  }
  for (const tombstone of tombstones) {
    if (
      !isRecord(tombstone) ||
      typeof tombstone.normalizedWord !== "string" ||
      !isValidIso(tombstone.deletedAt)
    ) {
      corrupt("同步数据 tombstones 条目无效");
    }
  }

  return raw as unknown as SyncStoreFile;
}

async function loadState(path: string): Promise<SyncState> {
  const cached = stateByPath.get(path);
  if (cached) return cached;
  const inflight = loadPromisesByPath.get(path);
  if (inflight) return inflight;

  const promise = (async (): Promise<SyncState> => {
    let rawText: string;
    try {
      rawText = await readFile(path, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        // 首次使用：内存空库；下次有变更时才落盘
        const empty = emptyState();
        stateByPath.set(path, empty);
        return empty;
      }
      throw new SyncStoreError("IO", "读取同步数据失败");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new SyncStoreError("CORRUPT", "同步数据文件损坏（JSON 解析失败）");
    }

    const file = validateStoreFile(parsed);
    const state: SyncState = {
      revision: file.revision,
      updatedAt: file.updatedAt,
      words: file.words,
      events: file.events,
      captureInbox: file.captureInbox,
      tombstones: file.tombstones,
    };
    stateByPath.set(path, state);
    return state;
  })();

  loadPromisesByPath.set(path, promise);
  try {
    return await promise;
  } catch (error) {
    loadPromisesByPath.delete(path);
    throw error;
  }
}

/** 读取当前服务端状态（返回内部对象，调用方只读，不要原地修改） */
export async function readSyncState(): Promise<SyncState> {
  return loadState(getSyncStorePath());
}

export interface SyncUpdateOutcome<T> {
  revision: number;
  updatedAt: string;
  changed: boolean;
  result: T;
}

export interface SyncMutation<T> {
  next: SyncState;
  result: T;
  changed: boolean;
}

/**
 * 串行读-改-写：mutator 在队列锁内执行；只有 changed=true 才 revision+1、
 * updatedAt 更新并原子持久化；changed=false 时完全不写盘。
 */
export function updateSyncState<T>(
  mutator: (current: SyncState) => SyncMutation<T>
): Promise<SyncUpdateOutcome<T>> {
  const run = updateQueue.then(async (): Promise<SyncUpdateOutcome<T>> => {
    const path = getSyncStorePath();
    const current = await loadState(path);
    const outcome = mutator(current);

    if (!outcome.changed) {
      return {
        revision: current.revision,
        updatedAt: current.updatedAt,
        changed: false,
        result: outcome.result,
      };
    }

    const next: SyncState = {
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      words: outcome.next.words,
      events: outcome.next.events,
      captureInbox: outcome.next.captureInbox,
      tombstones: outcome.next.tombstones,
    };
    await persistState(path, next);
    stateByPath.set(path, next);
    return {
      revision: next.revision,
      updatedAt: next.updatedAt,
      changed: true,
      result: outcome.result,
    };
  });

  // 无论成功失败都让队列继续（失败不应卡死后续同步）
  updateQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function persistState(path: string, state: SyncState): Promise<void> {
  const dir = dirname(path);
  const tempPath = join(
    dir,
    `.${SYNC_STORE_FILENAME}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  );
  const payload = JSON.stringify({
    version: SYNC_STORE_VERSION,
    revision: state.revision,
    updatedAt: state.updatedAt,
    words: state.words,
    events: state.events,
    captureInbox: state.captureInbox,
    tombstones: state.tombstones,
  });

  // 1) 写临时文件（0600），失败不碰正式文件
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(tempPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      await chmod(tempPath, 0o600);
    } catch {
      // Windows/受限文件系统可能不支持 chmod：忽略（Linux 生产有效）
    }
  } catch {
    await unlink(tempPath).catch(() => undefined);
    throw new SyncStoreError("IO", "写入同步数据失败");
  }

  // 2) 原子替换；Windows 下 rename 覆盖偶发 EPERM，退化为删后改名（仅开发环境）
  try {
    await rename(tempPath, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EEXIST" || code === "EACCES") {
      try {
        await unlink(path).catch(() => undefined);
        await rename(tempPath, path);
      } catch {
        await unlink(tempPath).catch(() => undefined);
        throw new SyncStoreError("IO", "写入同步数据失败");
      }
    } else {
      await unlink(tempPath).catch(() => undefined);
      throw new SyncStoreError("IO", "写入同步数据失败");
    }
  }

  try {
    await chmod(path, 0o600);
  } catch {
    // 同 temp chmod：非 POSIX 环境忽略
  }
}
