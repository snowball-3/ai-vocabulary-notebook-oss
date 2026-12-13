"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/Icon";

/**
 * 登录页（单用户密码）。
 *
 * 只负责 UI 与调用 `/api/auth/login`；鉴权、Cookie 与限流由服务端实现。
 * 成功后读取 `?next=` 并站内跳转（用 window.location.search，避免 useSearchParams
 * 需要 Suspense 边界的问题）。
 */

/** 只接受站内绝对路径，避免开放重定向 */
function resolveNextPath(): string {
  if (typeof window === "undefined") return "/";
  const next = new URLSearchParams(window.location.search).get("next");
  if (!next) return "/";
  if (!next.startsWith("/") || next.startsWith("//")) return "/";
  return next;
}

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    if (!password) {
      setError("请输入访问密码");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (response.ok) {
        router.replace(resolveNextPath());
        return;
      }

      if (response.status === 401) {
        setError("密码错误，请重试");
      } else if (response.status === 429) {
        setError("尝试次数过多，请稍后再试");
      } else if (response.status === 503) {
        setError("服务端未配置登录密码（请检查服务端 env）");
      } else {
        setError(`登录失败（${response.status}），请稍后重试`);
      }
    } catch {
      setError("网络错误，请检查连接后重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm animate-fade-in">
        <div className="card p-6 sm:p-7">
          {/* 品牌 */}
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-forest-soft text-forest">
              <Icon name="book" size={20} />
            </span>
            <div className="min-w-0">
              <p className="text-[0.75rem] uppercase tracking-[0.18em] text-ink-faint">
                Ink &amp; Paper
              </p>
              <h1 className="font-display text-xl leading-tight text-ink truncate">AI 生词本</h1>
            </div>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-ink-soft">
            私人词库，请输入访问密码。
          </p>

          <form onSubmit={handleSubmit} className="mt-5 space-y-3">
            <div>
              <label
                htmlFor="access-password"
                className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-ink-faint"
              >
                访问密码
              </label>
              <input
                id="access-password"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="请输入密码"
                className="input mt-1.5"
                autoFocus
                autoComplete="current-password"
                disabled={submitting}
                suppressHydrationWarning
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-line bg-clay-soft px-3 py-2 text-xs leading-relaxed text-clay"
              >
                <Icon name="x" size={14} className="mt-0.5 flex-shrink-0" />
                <span className="break-words">{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !password}
              className="btn-primary w-full py-2.5"
            >
              {submitting ? "登录中..." : "登录"}
            </button>
          </form>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-[0.75rem] text-ink-faint">
            <Icon name="clock" size={13} />
            登录后会话保持 7 天
          </p>
        </div>

        <p className="mt-4 text-center text-[0.75rem] leading-relaxed text-ink-faint">
          仅供私人使用 · 请勿分享访问密码
        </p>
      </div>
    </div>
  );
}
