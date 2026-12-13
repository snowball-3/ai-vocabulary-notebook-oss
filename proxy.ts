import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  AUTH_FAIL_CLOSED_CODE,
  AUTH_FAIL_CLOSED_MESSAGE,
  SESSION_COOKIE_NAME,
  getAuthState,
  verifySessionToken,
} from "@/lib/server/auth";

/**
 * 单用户鉴权入口（Next 16 Proxy，默认 Node.js runtime）。
 *
 * 规则：
 * - 生产环境未配置 VOCAB_PASSWORD：所有页面/API → 503（fail-closed，绝不裸奔）；
 * - 开发环境未配置密码 / VOCAB_AUTH_DISABLED=1：放行（仅开发）；
 * - 白名单路径（登录/登出/健康检查/静态资源/词典数据）直接放行；
 * - 已登录访问 /login → 302 首页；
 * - 未登录页面 → 302 /login?next=<pathname+search>；未登录 API → 401 JSON。
 *
 * 注意：Proxy 与应用模块边界独立，这里只 import lib/server/auth.ts 的纯函数，
 * 不依赖任何应用侧可变状态。
 */

/** 精确匹配放行的路径 */
const PUBLIC_EXACT_PATHS = new Set<string>([
  "/login",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/health/live",
  "/manifest.json",
  "/sw.js",
  "/favicon.ico",
  "/robots.txt",
]);

/** 前缀匹配放行的路径 */
const PUBLIC_PATH_PREFIXES = ["/_next/", "/icon-", "/dict/"];

/** 常见静态资源扩展名（matcher 已排除，这里再兜底一次） */
const STATIC_ASSET_PATTERN =
  /\.(?:png|jpe?g|svg|webp|gif|ico|woff2?|ttf|map)$/i;

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
  if (STATIC_ASSET_PATTERN.test(pathname)) return true;
  return PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** 纯静态资源（不含页面/API）：fail-closed 时也放行，保证 503 页面与登录页资源可加载 */
function isStaticOnlyPath(pathname: string): boolean {
  if (STATIC_ASSET_PATTERN.test(pathname)) return true;
  if (pathname === "/manifest.json" || pathname === "/sw.js") return true;
  if (pathname === "/favicon.ico" || pathname === "/robots.txt") return true;
  return (
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/icon-") ||
    pathname.startsWith("/dict/")
  );
}

function isApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

/** 从 Cookie 或 Authorization: Bearer 中取会话 token（Bearer 供健康检查外脚本可选使用） */
function getSessionToken(request: NextRequest): string | null {
  const cookieToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (cookieToken) return cookieToken;
  const authorization = request.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    return authorization.slice("bearer ".length).trim();
  }
  return null;
}

function isAuthenticated(request: NextRequest): boolean {
  return verifySessionToken(getSessionToken(request));
}

function failClosedResponse(pathname: string): NextResponse {
  if (isApiPath(pathname)) {
    return NextResponse.json(
      { error: { code: AUTH_FAIL_CLOSED_CODE, message: AUTH_FAIL_CLOSED_MESSAGE } },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>服务未就绪</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #f6f5f2; color: #2b2b2b; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
  @media (prefers-color-scheme: dark) { body { background: #16181d; color: #e8e6e1; } }
  main { max-width: 34rem; padding: 2rem; }
  h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
  p { font-size: 0.9rem; line-height: 1.6; margin: 0.25rem 0; opacity: 0.85; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(127,127,127,0.15); padding: 0.1rem 0.35rem; border-radius: 0.25rem; }
</style>
</head>
<body>
<main>
  <h1>服务未就绪</h1>
  <p>本服务未配置登录密码，出于安全考虑已锁定。</p>
  <p>请在部署环境的 <code>.env.local</code> 中设置 <code>VOCAB_PASSWORD</code> 后重启服务。</p>
</main>
</body>
</html>`;
  return new NextResponse(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const authState = getAuthState();

  // 生产未配置密码：整体 fail-closed（纯静态资源除外，保证 503 页面能渲染）
  if (authState.mode === "fail_closed") {
    if (isStaticOnlyPath(pathname)) return NextResponse.next();
    return failClosedResponse(pathname);
  }

  // 开发显式关闭鉴权：全部放行
  if (authState.mode === "disabled") {
    return NextResponse.next();
  }

  const authenticated = isAuthenticated(request);
  const isPublic = isPublicPath(pathname);

  // 已登录访问 /login：回首页
  if (pathname === "/login" && authenticated) {
    return NextResponse.redirect(new URL("/", request.url), 302);
  }

  if (isPublic) {
    return NextResponse.next();
  }

  if (authenticated) {
    return NextResponse.next();
  }

  if (isApiPath(pathname)) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "未登录或会话已过期，请先登录" } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  // 页面：302 到登录页，并带上原目标（登录成功后回跳）
  const loginUrl = new URL("/login", request.url);
  const nextTarget = `${pathname}${search ?? ""}`;
  if (nextTarget) loginUrl.searchParams.set("next", nextTarget);
  return NextResponse.redirect(loginUrl, 302);
}

export const config = {
  matcher: [
    /*
     * 排除静态资源（图片/字体/favicon 等）与 Next 内部静态目录；
     * /login、/api/**、/dict/**、/sw.js、/manifest.json、/robots.txt 仍会进入 proxy。
     */
    "/((?!_next/static|_next/image|favicon.ico|icon-.*|manifest-icon-.*|.*\\.(?:png|jpe?g|svg|webp|gif|ico|woff2?|ttf|map)$).*)",
  ],
};
