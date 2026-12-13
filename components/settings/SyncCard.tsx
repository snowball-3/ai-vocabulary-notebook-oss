"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { formatDateTime } from "@/components/settings/helpers";
import { syncNow } from "@/lib/sync/engine";
import { getDeviceLabel, readMeta } from "@/lib/sync/meta";
import { useSyncStatus } from "@/lib/sync/status";
import type { SyncStatusState } from "@/lib/sync/types";

const STATUS_TEXT: Record<SyncStatusState, { label: string; className: string }> = {
  idle: { label: "未开始", className: "badge-ok" },
  syncing: { label: "同步中…", className: "badge-due" },
  synced: { label: "已同步", className: "badge-ok" },
  offline: { label: "离线", className: "badge-warn" },
  error: { label: "同步失败", className: "badge-danger" },
  unauthorized: { label: "未登录", className: "badge-danger" },
};

/**
 * 设置页「多端同步」卡片：设备 / 状态 / 上次同步 / 服务端 revision / 待推送。
 * 只读状态并提供「立即同步」；同步逻辑全部在 lib/sync/engine.ts。
 */
export function SyncCard() {
  const status = useSyncStatus();
  const [deviceLabel, setDeviceLabel] = useState("");
  const [metaRevision, setMetaRevision] = useState<number | null>(null);
  const [metaLastSyncedAt, setMetaLastSyncedAt] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      setDeviceLabel(getDeviceLabel());
      const meta = readMeta();
      setMetaRevision(meta?.lastRevision ?? null);
      setMetaLastSyncedAt(meta?.lastSyncedAt ?? null);
    })();
  }, []);

  const revision = status.revision ?? metaRevision;
  const lastSyncedAt = status.lastSyncedAt ?? metaLastSyncedAt;
  const statusInfo = STATUS_TEXT[status.state];
  const busy = status.state === "syncing";

  function handleSyncNow() {
    void syncNow();
  }

  return (
    <SettingsCard
      title="多端同步"
      description="手机 / 电脑 / iPad 之间同步词库"
      icon="refresh"
    >
      <div className="space-y-3">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
          <div className="min-w-0">
            <dt className="text-[0.75rem] text-ink-faint">本机设备</dt>
            <dd className="truncate text-ink" title={deviceLabel || undefined}>
              {deviceLabel || "—"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[0.75rem] text-ink-faint">状态</dt>
            <dd>
              <span className={statusInfo.className}>{statusInfo.label}</span>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[0.75rem] text-ink-faint">上次同步</dt>
            <dd className="truncate text-ink tabular-nums">{formatDateTime(lastSyncedAt)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[0.75rem] text-ink-faint">服务端版本</dt>
            <dd className="text-ink tabular-nums">
              {revision === null || revision === 0 ? "—" : `#${revision}`}
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="text-[0.75rem] text-ink-faint">本地待推送</dt>
            <dd className={status.pending ? "text-amber" : "text-ink-soft"}>
              {status.pending ? "有未推送的改动，稍后自动上传" : "已全部同步"}
            </dd>
          </div>
        </dl>

        {status.error && (
          <div className="break-words rounded-lg border border-line bg-clay-soft px-3 py-2 text-xs leading-relaxed text-clay">
            {status.error}
          </div>
        )}

        {status.state === "unauthorized" ? (
          <Link href="/login" className="btn-secondary text-sm">
            <Icon name="arrow-right" size={15} />
            重新登录
          </Link>
        ) : (
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={busy}
            className="btn-secondary text-sm disabled:opacity-50"
          >
            <Icon name="refresh" size={15} />
            {busy ? "同步中…" : status.state === "error" ? "重试" : "立即同步"}
          </button>
        )}

        <p className="text-[0.75rem] leading-relaxed text-ink-faint">
          多端约几秒内同步；服务器只存你的词库数据，需登录访问。本地数据仍是主副本，离线也能正常使用。
        </p>
      </div>
    </SettingsCard>
  );
}
