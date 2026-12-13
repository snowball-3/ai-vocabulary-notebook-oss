import { generateId } from "@/lib/utils";

/**
 * 同步元信息（localStorage）：
 * deviceId / deviceLabel / lastRevision / lastSyncedAt。
 *
 * 读取时做宽容校验：JSON 损坏、字段类型不对都当作"没有 meta"，
 * 由引擎重新生成，避免坏数据让同步永久失败。
 */

const META_KEY = "ai-vocab-sync-meta";
const DEVICE_LABEL_KEY = "ai-vocab-sync-device-label";

export interface SyncMeta {
  deviceId: string;
  deviceLabel: string;
  /** 已同步到的服务端 revision；0 = 从未同步 */
  lastRevision: number;
  lastSyncedAt: string | null;
}

function safeGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // 隐私模式下写不进去：只影响刷新后的持久化
  }
}

/** 浏览器的粗略名字（用于多端区分） */
export function detectBrowserName(userAgent: string): string {
  if (!userAgent) return "浏览器";
  if (/Edg\//i.test(userAgent)) return "Edge";
  if (/OPR\/|Opera/i.test(userAgent)) return "Opera";
  if (/Chrome\//i.test(userAgent) && !/Edg\//i.test(userAgent)) return "Chrome";
  if (/Firefox\//i.test(userAgent)) return "Firefox";
  if (/Safari\//i.test(userAgent)) return "Safari";
  return "浏览器";
}

/** 操作系统的粗略名字（用于多端区分） */
export function detectOsName(userAgent: string): string {
  if (!userAgent) return "未知系统";
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return "Android";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "Mac";
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Linux/i.test(userAgent)) return "Linux";
  return "未知系统";
}

/** 设备名，例如 "Chrome · Windows"；持久化后刷新不变 */
export function getDeviceLabel(): string {
  const stored = safeGet(DEVICE_LABEL_KEY);
  if (stored) return stored;
  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const label = `${detectBrowserName(userAgent)} · ${detectOsName(userAgent)}`;
  safeSet(DEVICE_LABEL_KEY, label);
  return label;
}

export function getOrCreateDeviceId(): string {
  const meta = readMeta();
  if (meta?.deviceId) return meta.deviceId;
  return generateId();
}

function isValidMeta(value: unknown): value is SyncMeta {
  if (typeof value !== "object" || value === null) return false;
  const meta = value as Record<string, unknown>;
  return (
    typeof meta.deviceId === "string" &&
    meta.deviceId.length > 0 &&
    typeof meta.deviceLabel === "string" &&
    typeof meta.lastRevision === "number" &&
    Number.isFinite(meta.lastRevision) &&
    meta.lastRevision >= 0 &&
    (meta.lastSyncedAt === null || typeof meta.lastSyncedAt === "string")
  );
}

export function readMeta(): SyncMeta | null {
  const raw = safeGet(META_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidMeta(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeMeta(meta: SyncMeta): void {
  safeSet(META_KEY, JSON.stringify(meta));
}

/** 读取或初始化 meta（deviceId/label 缺失时补上） */
export function ensureMeta(): SyncMeta {
  const existing = readMeta();
  if (existing) return existing;
  const meta: SyncMeta = {
    deviceId: getOrCreateDeviceId(),
    deviceLabel: getDeviceLabel(),
    lastRevision: 0,
    lastSyncedAt: null,
  };
  writeMeta(meta);
  return meta;
}

export function updateMeta(patch: Partial<SyncMeta>): SyncMeta {
  const meta = { ...ensureMeta(), ...patch };
  writeMeta(meta);
  return meta;
}
