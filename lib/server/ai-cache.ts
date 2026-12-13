import { createHash } from "node:crypto";

/**
 * AI 结果缓存（**仅服务端**，进程内内存）。
 *
 * 背景：/api/lookup-word 与 /api/enrich-word 每次都会真实调用 DeepSeek。
 * 同一个词 + 同一段原文重复查询（删了重加、换设备重新收词、批量补旧词重跑）
 * 会重复付费，且两次结果可能不一致。这里按「提示词版本 + 入参」做一层缓存。
 *
 * 设计：
 * - key 由入参拼接后 sha256 截断——原文可能很长，不把原文直接当 key；
 * - `AI_CACHE_VERSION` 改 prompt / 清洗规则时必须 +1，旧缓存自动失效；
 * - 每个桶最多 500 条，TTL 7 天，超出按插入顺序淘汰（LRU 近似）；
 * - 只缓存成功结果（抛错的调用不写缓存）；
 * - 进程内内存：服务重启/部署即清空，跨实例不共享——这是有意的（零依赖、零配置）。
 */

/** 改 prompt / 输出契约 / 清洗规则时 +1 */
export const AI_CACHE_VERSION = "v0.11";

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES_PER_BUCKET = 500;

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const buckets = new Map<string, Map<string, CacheEntry>>();

function bucketOf(name: string): Map<string, CacheEntry> {
  let bucket = buckets.get(name);
  if (!bucket) {
    bucket = new Map<string, CacheEntry>();
    buckets.set(name, bucket);
  }
  return bucket;
}

/** 入参 → 稳定缓存键（原文只参与哈希，不落内存明文） */
export function cacheKey(parts: Array<string | null | undefined | number>): string {
  const joined = parts.map((part) => (part === null || part === undefined ? "" : String(part))).join("\u0000");
  return createHash("sha256").update(joined).digest("hex").slice(0, 32);
}

export function getCached<T>(name: string, key: string): T | undefined {
  const bucket = buckets.get(name);
  if (!bucket) return undefined;
  const hit = bucket.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    bucket.delete(key);
    return undefined;
  }
  return hit.value as T;
}

export function setCached<T>(name: string, key: string, value: T): void {
  const bucket = bucketOf(name);
  // 重新插入让最近使用排在最后（Map 保序），实现近似 LRU 淘汰
  bucket.delete(key);
  bucket.set(key, { value, expiresAt: Date.now() + TTL_MS });
  while (bucket.size > MAX_ENTRIES_PER_BUCKET) {
    const oldest = bucket.keys().next().value;
    if (oldest === undefined) break;
    bucket.delete(oldest);
  }
}

/** 命中即返回；未命中执行并写入缓存。返回是否命中，便于在响应头里标注。 */
export async function withAiCache<T>(
  name: string,
  key: string,
  run: () => Promise<T>
): Promise<{ value: T; cached: boolean }> {
  const hit = getCached<T>(name, key);
  if (hit !== undefined) return { value: hit, cached: true };
  const value = await run();
  setCached(name, key, value);
  return { value, cached: false };
}

/** 测试/排障用：清空全部桶 */
export function clearAiCache(): void {
  buckets.clear();
}

/** 测试/排障用：统计 */
export function aiCacheStats(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, bucket] of buckets) out[name] = bucket.size;
  return out;
}
