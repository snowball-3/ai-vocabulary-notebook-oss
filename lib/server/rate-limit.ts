/**
 * 进程内固定窗口限流（单用户自托管够用，不引入 Redis）。
 *
 * 只用于 API 路由（Node runtime 单进程）。Proxy 不依赖本模块（Proxy 与
 * 应用模块边界独立，且可能被部署到不同执行环境）。
 */

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateLimitBucket>();

/** Map 上限保护：超过后清理过期桶，避免长期运行内存无限增长 */
const MAX_BUCKETS = 5000;

export interface RateLimitStatus {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** 当前窗口重置时间（epoch ms） */
  resetAt: number;
}

function normalize(limit: number, windowMs: number): { limit: number; windowMs: number } {
  return {
    limit: Math.max(1, Math.floor(Number.isFinite(limit) ? limit : 1)),
    windowMs: Math.max(1, Math.floor(Number.isFinite(windowMs) ? windowMs : 1000)),
  };
}

function pruneExpired(now: number): void {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/** 只读检查（不消耗配额），用于「先判断是否已被限流」再验证密码 */
export function peekRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): RateLimitStatus {
  const normalized = normalize(limit, windowMs);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    return {
      allowed: true,
      limit: normalized.limit,
      remaining: normalized.limit,
      resetAt: now + normalized.windowMs,
    };
  }
  if (bucket.count >= normalized.limit) {
    return { allowed: false, limit: normalized.limit, remaining: 0, resetAt: bucket.resetAt };
  }
  return {
    allowed: true,
    limit: normalized.limit,
    remaining: normalized.limit - bucket.count,
    resetAt: bucket.resetAt,
  };
}

/**
 * 消耗一次配额（固定窗口）：窗口内超过 limit 后返回 allowed=false。
 * 用于 API 限流和登录失败计数。
 */
export function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): RateLimitStatus {
  const normalized = normalize(limit, windowMs);
  pruneExpired(now);

  const existing = buckets.get(key);
  const bucket =
    !existing || existing.resetAt <= now
      ? { count: 0, resetAt: now + normalized.windowMs }
      : existing;

  if (bucket.count >= normalized.limit) {
    buckets.set(key, bucket);
    return { allowed: false, limit: normalized.limit, remaining: 0, resetAt: bucket.resetAt };
  }

  bucket.count += 1;
  buckets.set(key, bucket);
  return {
    allowed: true,
    limit: normalized.limit,
    remaining: Math.max(0, normalized.limit - bucket.count),
    resetAt: bucket.resetAt,
  };
}

/** 清空某个 key 的计数（登录成功后重置失败计数） */
export function resetRateLimit(key: string): void {
  buckets.delete(key);
}

/**
 * 取客户端 IP：反向代理后取 X-Forwarded-For 第一段（由最近的代理写入），
 * 兜底 X-Real-IP；都没有时返回 "unknown"（仍会被统一限流）。
 */
export function getClientIpFromHeaders(headers: {
  get(name: string): string | null;
}): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip");
  if (realIp) {
    const trimmed = realIp.trim();
    if (trimmed) return trimmed;
  }
  return "unknown";
}
