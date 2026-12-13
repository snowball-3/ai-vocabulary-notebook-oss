import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * 单用户登录/会话（纯函数，Node.js runtime）。
 *
 * 设计目标：
 * - 生产环境 fail-closed：未配置 VOCAB_PASSWORD 时不允许任何页面/API 裸奔；
 * - 开发环境默认放行（不配置密码时），显式 VOCAB_AUTH_DISABLED=1 也可关闭；
 * - 会话是无状态签名 cookie：`<expMs>.<hmacSha256Base64url(expMs)>`，
 *   HMAC 密钥优先 VOCAB_SESSION_SECRET，未配置时回退到 VOCAB_PASSWORD。
 *
 * 注意：本文件被 proxy.ts import，只能依赖 node:crypto 与 process.env，
 * 不得引入应用侧可变模块（Proxy 与应用模块边界独立）。
 */

export const SESSION_COOKIE_NAME = "vocab_session";
/** 会话有效期：7 天 */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const AUTH_DISABLED_ENV = "VOCAB_AUTH_DISABLED";
export const AUTH_FAIL_CLOSED_CODE = "AUTH_NOT_CONFIGURED";
export const AUTH_FAIL_CLOSED_MESSAGE =
  "服务未配置登录密码（VOCAB_PASSWORD），已锁定，请联系管理员";

export type AuthMode = "disabled" | "enabled" | "fail_closed";

export interface AuthState {
  mode: AuthMode;
  /** 仅 fail_closed 时有值（用于页面提示，不含密码等敏感信息） */
  reason: string | null;
}

export interface SessionCookieOptions {
  httpOnly: true;
  path: "/";
  sameSite: "lax";
  secure: boolean;
  maxAge: number;
}

/** 读取非空环境变量（空白视为未配置） */
function envValue(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function getAuthPassword(): string | null {
  return envValue("VOCAB_PASSWORD");
}

/** HMAC 密钥：VOCAB_SESSION_SECRET 未配置时回退到登录密码 */
export function getSessionSecret(): string | null {
  return envValue("VOCAB_SESSION_SECRET") ?? getAuthPassword();
}

function isAuthDisabledFlag(): boolean {
  return process.env[AUTH_DISABLED_ENV] === "1";
}

/**
 * 当前鉴权状态：
 * - 生产：有密码 → enabled；无密码 → fail_closed（即使设置了 AUTH_DISABLED 也不放行）；
 * - 非生产：未配置密码或显式 AUTH_DISABLED=1 → disabled；配置了密码 → enabled。
 */
export function getAuthState(): AuthState {
  const password = getAuthPassword();
  if (isProduction()) {
    if (!password) {
      return { mode: "fail_closed", reason: "VOCAB_PASSWORD 未配置" };
    }
    return { mode: "enabled", reason: null };
  }
  if (isAuthDisabledFlag() || !password) {
    return { mode: "disabled", reason: null };
  }
  return { mode: "enabled", reason: null };
}

function hmacBase64Url(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * 生成会话 token（expMs.hmacBase64url）；非 enabled 状态或缺少密钥返回 null。
 * @param now 可注入时间，便于测试
 */
export function createSessionToken(now: number = Date.now()): string | null {
  const state = getAuthState();
  const secret = getSessionSecret();
  if (state.mode !== "enabled" || !secret) return null;
  const expMs = now + SESSION_TTL_MS;
  const payload = String(expMs);
  return `${payload}.${hmacBase64Url(payload, secret)}`;
}

/**
 * 校验会话 token：格式、过期时间、HMAC 签名全部通过才有效。
 * 使用 timingSafeEqual 比较签名，避免时序侧信道。
 */
export function verifySessionToken(
  token: string | null | undefined,
  now: number = Date.now()
): boolean {
  const secret = getSessionSecret();
  if (!secret || typeof token !== "string") return false;

  const dot = token.indexOf(".");
  // 必须恰好一个 "."（base64url 字母表不含 "."）
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return false;

  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^\d{1,16}$/.test(payload) || signature.length === 0) return false;

  const expMs = Number(payload);
  if (!Number.isSafeInteger(expMs) || expMs <= now) return false;

  const expected = hmacBase64Url(payload, secret);
  let actualBuffer: Buffer;
  let expectedBuffer: Buffer;
  try {
    actualBuffer = Buffer.from(signature, "base64url");
    expectedBuffer = Buffer.from(expected, "base64url");
  } catch {
    return false;
  }
  if (
    actualBuffer.length === 0 ||
    actualBuffer.length !== expectedBuffer.length
  ) {
    return false;
  }
  try {
    return timingSafeEqual(actualBuffer, expectedBuffer);
  } catch {
    return false;
  }
}

/**
 * 密码比较：双方先 sha256 再 timingSafeEqual，
 * 这样长度不同也不会泄露信息（且始终走常量时间比较）。
 */
export function isValidPassword(candidate: unknown): boolean {
  const password = getAuthPassword();
  if (!password || typeof candidate !== "string" || candidate.length === 0) {
    return false;
  }
  try {
    return timingSafeEqual(sha256(candidate), sha256(password));
  } catch {
    return false;
  }
}

/** 会话 cookie 属性：HttpOnly / Path=/ / SameSite=Lax / 生产 Secure / 7 天 */
export function getSessionCookieOptions(): SessionCookieOptions {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: isProduction(),
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

/** 清除 cookie 用（maxAge=0） */
export function getClearedSessionCookieOptions(): SessionCookieOptions {
  return { ...getSessionCookieOptions(), maxAge: 0 };
}
