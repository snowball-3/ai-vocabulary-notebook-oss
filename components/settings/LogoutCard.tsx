"use client";

import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "@/components/settings/SettingsCard";

/**
 * 「登录与安全」卡片：说明单用户密码保护，并提供退出登录。
 * 退出接口由服务端实现（POST /api/auth/logout）；这里只做 UI 与跳转。
 */
export function LogoutCard() {
  const [loading, setLoading] = useState(false);

  async function handleLogout() {
    if (loading) return;
    setLoading(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // 网络异常也回登录页：重新登录会覆盖旧会话
    } finally {
      window.location.href = "/login";
    }
  }

  return (
    <SettingsCard
      title="登录与安全"
      description="单用户密码保护：打开站点需要输入访问密码。"
      icon="target"
    >
      <div className="space-y-3">
        <div className="space-y-1.5 text-sm leading-relaxed text-ink-soft">
          <p>登录后 7 天内免登录；退出后需重新输入访问密码。</p>
          <p className="text-xs text-ink-faint">退出登录不会清除本机词库数据。</p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          disabled={loading}
          className="btn-secondary border-clay/40 px-3.5 py-2 text-sm text-clay transition-colors hover:border-clay/60 hover:bg-clay-soft/60 disabled:opacity-50"
        >
          <Icon name="arrow-right" size={15} />
          {loading ? "退出中..." : "退出登录"}
        </button>
      </div>
    </SettingsCard>
  );
}
