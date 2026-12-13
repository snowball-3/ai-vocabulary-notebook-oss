import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  consumeRateLimit,
  getClientIpFromHeaders,
} from "@/lib/server/rate-limit";

/**
 * API 路由防护：
 * 1) 同源校验（防 CSRF）：有 Origin 且 host 与请求 Host 不一致 → 403；
 * 2) 固定窗口限流（按 IP，X-Forwarded-For 取第一段）→ 超限 429 + Retry-After。
 *
 * 用法：在 route handler 最前面调用；返回非 null 时直接 return。
 * 注意：这是 proxy 会话鉴权之外的第二道防线（proxy 负责"有没有登录"，
 * 这里负责"跨站请求/刷接口"）。
 */

export interface GuardOptions {
  /** 限流分桶名，例如 "lookup-word" */
  bucket: string;
  /** 窗口内允许次数 */
  limit: number;
  /** 窗口长度（毫秒） */
  windowMs: number;
}

function jsonError(
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store", ...headers } }
  );
}

/** 同源检查：Origin 缺失（curl/同源 GET 等）视为通过，存在则必须 host 一致 */
function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = (
      request.headers.get("host") ?? new URL(request.url).host
    ).toLowerCase();
    return originHost.length > 0 && originHost === requestHost;
  } catch {
    return false;
  }
}

/**
 * @returns 需要直接返回的 NextResponse（403/429）；通过则返回 null。
 */
export function guardApiRequest(
  request: NextRequest,
  options: GuardOptions
): NextResponse | null {
  if (!isSameOrigin(request)) {
    return jsonError(403, "FORBIDDEN_ORIGIN", "跨站请求被拒绝");
  }

  const ip = getClientIpFromHeaders(request.headers);
  const status = consumeRateLimit(
    `${options.bucket}:${ip}`,
    options.limit,
    options.windowMs
  );
  if (!status.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((status.resetAt - Date.now()) / 1000)
    );
    return jsonError(429, "RATE_LIMITED", "请求过于频繁，请稍后再试", {
      "Retry-After": String(retryAfterSeconds),
    });
  }

  return null;
}
