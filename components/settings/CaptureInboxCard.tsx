"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { storage } from "@/lib/storage/indexeddb";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";

interface CaptureInboxCardProps {
  /** 导入等操作后父级自增，用于刷新待补全数量 */
  refreshKey?: number;
}

export function CaptureInboxCard({ refreshKey = 0 }: CaptureInboxCardProps) {
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    storage
      .countCaptureItems("pending")
      .then((count) => {
        if (cancelled) return;
        setPendingCount(count);
        setLoadError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setPendingCount(null);
        setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return (
    <SettingsCard
      title="收词箱"
      description="收词先落盘、再补全：这里保存还没补全释义的词，联网后可在收词箱里重试"
      icon="inbox"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          {loadError ? (
            <p className="text-sm text-clay">收词箱数量读取失败（不影响已有数据）</p>
          ) : pendingCount === null ? (
            <p className="text-sm text-ink-faint">读取中…</p>
          ) : pendingCount > 0 ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
              <span>待补全</span>
              <span className="badge-warn">{pendingCount} 个</span>
              <span>单词</span>
            </p>
          ) : (
            <p className="flex items-center gap-2 text-sm text-ink-faint">
              <Icon name="check" size={15} className="text-forest" />
              收词箱是空的
            </p>
          )}
          <p className="mt-1 text-xs leading-relaxed text-ink-faint">
            收词箱内容也会随导出备份一起保存、随导入一起合并。
          </p>
        </div>
        <Link href="/inbox" className="btn-secondary shrink-0 py-1.5 text-sm">
          打开收词箱
          <Icon name="arrow-right" size={15} />
        </Link>
      </div>
    </SettingsCard>
  );
}
