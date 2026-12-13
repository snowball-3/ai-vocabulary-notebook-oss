"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { CaptureItem } from "@/lib/types";
import { Icon } from "@/components/ui/Icon";
import { CaptureStatusBadge } from "@/components/capture/CaptureStatusBadge";

function formatCaptureTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortenUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.hostname}${path}`.slice(0, 48);
  } catch {
    return url.slice(0, 48);
  }
}

interface CaptureItemCardProps {
  item: CaptureItem;
  /** 正在重试/补全当前条目 */
  busy?: boolean;
  /** 离线等原因暂时不能重试 */
  retryDisabled?: boolean;
  onRetry: (id: string) => void;
  onDelete: (id: string) => void;
}

/**
 * 收词箱条目卡片：pending / failed。
 * pending 显示「待补全」，failed 必须显示失败原因，不做成功伪装。
 */
export function CaptureItemCard({
  item,
  busy = false,
  retryDisabled = false,
  onRetry,
  onDelete,
}: CaptureItemCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  return (
    <div className="card px-4 py-3.5 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <p className="font-display text-base text-ink break-words min-w-0">
          {item.text}
        </p>
        <CaptureStatusBadge status={item.status} />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.75rem] text-ink-faint">
        <span className="tabular-nums">{formatCaptureTime(item.createdAt)}</span>
        {item.attempts > 0 && <span>已尝试 {item.attempts} 次</span>}
        {item.sourceUrl && (
          <a
            href={item.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-forest hover:text-forest-deep transition-colors truncate max-w-[12rem]"
            title={item.sourceUrl}
          >
            {shortenUrl(item.sourceUrl)}
          </a>
        )}
      </div>

      {item.contextExcerpt && (
        <p className="text-xs text-ink-soft line-clamp-2 break-words leading-relaxed">
          {item.contextExcerpt}
        </p>
      )}

      {item.status === "failed" && (
        <div className="rounded-lg bg-clay-soft border border-line px-3 py-2">
          <p className="text-xs text-clay break-words">
            补全失败：{item.lastError || "未知原因"}
          </p>
          <p className="text-[0.75rem] text-ink-faint mt-0.5">
            内容仍保存在本地，可重试或手动补全
          </p>
        </div>
      )}

      {item.status === "pending" && (
        <p className="text-[0.75rem] text-amber">
          已安全保存在本地，等待 AI 补全为正式词条
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => onRetry(item.id)}
          disabled={busy || retryDisabled}
          className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
        >
          <Icon name="refresh" size={15} />
          {busy ? "补全中..." : item.status === "failed" ? "重试" : "立即补全"}
        </button>
        <Link
          href={`/add?word=${encodeURIComponent(item.text)}&capture=${encodeURIComponent(item.id)}`}
          className="btn-secondary px-3 py-1.5 text-xs"
        >
          <Icon name="pen" size={15} />
          手动补全
        </Link>
        <button
          type="button"
          onClick={() => {
            if (!confirmDelete) {
              setConfirmDelete(true);
              return;
            }
            setConfirmDelete(false);
            onDelete(item.id);
          }}
          disabled={busy}
          className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg font-medium transition-colors disabled:opacity-50 ${
            confirmDelete
              ? "bg-clay-soft text-clay hover:bg-clay-soft/70"
              : "text-ink-faint hover:bg-paper-deep hover:text-ink"
          }`}
        >
          <Icon name="trash" size={15} />
          {confirmDelete ? "确认删除？" : "删除"}
        </button>
      </div>
    </div>
  );
}
