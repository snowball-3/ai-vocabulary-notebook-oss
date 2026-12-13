import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_FAIL_CLOSED_CODE,
  AUTH_FAIL_CLOSED_MESSAGE,
  SESSION_COOKIE_NAME,
  createSessionToken,
  getAuthState,
  getSessionCookieOptions,
  isValidPassword,
} from "@/lib/server/auth";
import {
  consumeRateLimit,
  getClientIpFromHeaders,
  peekRateLimit,
  resetRateLimit,
} from "@/lib/server/rate-limit";

/** 登录失败限流：同 IP 5 次失败 / 5 分钟，成功清零 */
const LOGIN_FAILURE_LIMIT = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function jsonError(
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>
): NextResponse {
  return noStore(
    NextResponse.json({ error: { code, message } }, { status, headers })
  );
}

function readPassword(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const password = (body as Record<string, unknown>).password;
  return typeof password === "string" ? password : null;
}

export async function POST(request: NextRequest) {
  const authState = getAuthState();

  // 生产未配置密码：fail-closed
  if (authState.mode === "fail_closed") {
    return jsonError(503, AUTH_FAIL_CLOSED_CODE, AUTH_FAIL_CLOSED_MESSAGE);
  }

  // 开发环境鉴权关闭：直接返回成功（不建会话，proxy 也全部放行）
  if (authState.mode === "disabled") {
    return noStore(NextResponse.json({ ok: true }));
  }

  const ip = getClientIpFromHeaders(request.headers);
  const limitKey = `login:${ip}`;

  // 先判断是否已被限流，避免继续做密码校验
  const peeked = peekRateLimit(limitKey, LOGIN_FAILURE_LIMIT, LOGIN_WINDOW_MS);
  if (!peeked.allowed) {
    const retryAfter = Math.max(
      1,
      Math.ceil((peeked.resetAt - Date.now()) / 1000)
    );
    return jsonError(429, "RATE_LIMITED", "尝试过于频繁，请稍后再试", {
      "Retry-After": String(retryAfter),
    });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "INVALID_INPUT", "请求体必须是有效的 JSON");
  }

  const password = readPassword(body);
  if (password === null || !isValidPassword(password)) {
    // 记一次失败（不区分"密码为空/类型错误/密码错误"，避免探测）
    consumeRateLimit(limitKey, LOGIN_FAILURE_LIMIT, LOGIN_WINDOW_MS);
    return jsonError(401, "INVALID_CREDENTIALS", "密码错误");
  }

  const token = createSessionToken();
  if (!token) {
    return jsonError(503, AUTH_FAIL_CLOSED_CODE, AUTH_FAIL_CLOSED_MESSAGE);
  }

  resetRateLimit(limitKey);
  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    ...getSessionCookieOptions(),
  });
  return noStore(response);
}
