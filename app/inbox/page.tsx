"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { CaptureItem } from "@/lib/types";
import { processCaptureQueue, retryCaptureItem } from "@/lib/capture";
import { storage } from "@/lib/storage/indexeddb";
import { useIsOnline } from "@/lib/use-online";
import { showToast } from "@/components/Toast";
import { LoadingState } from "@/components/LoadingState";
import { EmptyState } from "@/components/EmptyState";
import { CaptureItemCard } from "@/components/capture/CaptureItemCard";
import { Icon } from "@/components/ui/Icon";
import { useSyncApplied } from "@/lib/sync/use-sync";
import { BackButton } from "@/components/ui/BackButton";

/** 失败项优先（需要处理），同状态按时间倒序 */
function sortCaptureItems(items: CaptureItem[]): CaptureItem[] {
  return [...items].sort((a, b) => {
    if (a.status !== b.status) return a.status === "failed" ? -1 : 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

export default function InboxPage() {
  const isOffline = !useIsOnline();
  const [items, setItems] = useState<CaptureItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const [recentDone, setRecentDone] = useState<{ word: string; wordId: string } | null>(null);
  // 多端同步拉到新收词时自动刷新
  const syncApplied = useSyncApplied();

  const load = useCallback(async () => {
    try {
      const all = await storage.getCaptureItems();
      setItems(sortCaptureItems(all));
      setLoadError(null);
    } catch {
      setLoadError("收词箱读取失败，请刷新页面重试");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load, syncApplied]);

  async function handleRetry(id: string) {
    if (isOffline) {
      showToast("当前离线，联网后再补全", "info");
      return;
    }
    setBusyId(id);
    try {
      const result = await retryCaptureItem(id);
      if (result.ok) {
        setRecentDone({ word: result.word.word, wordId: result.word.id });
        showToast(`已入库：${result.word.word}`, "success");
      } else if (result.item.status === "pending") {
        // 离线导致的中断：数据层保留 pending，不算失败
        showToast("当前离线，收词仍保留在收词箱", "info");
      } else {
        showToast(`补全失败：${result.error}`, "error");
      }
      await load();
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") {
        showToast("该收词已不存在（可能已在其他页面补全）", "info");
        await load();
      } else {
        showToast("补全失败，请稍后再试", "error");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    try {
      await storage.deleteCaptureItem(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      showToast("已删除该收词", "info");
    } catch {
      showToast("删除失败，请重试", "error");
    }
  }

  async function handleRetryAll() {
    if (isOffline) {
      showToast("当前离线，联网后再补全", "info");
      return;
    }
    setRetryingAll(true);
    try {
      let created = 0;
      let failed = 0;
      let remaining = 0;

      // 失败项逐条重试（processCaptureQueue 只处理 pending）
      const failedItems = items.filter((item) => item.status === "failed");
      for (const item of failedItems) {
        try {
          const result = await retryCaptureItem(item.id);
          if (result.ok) created += 1;
          else if (result.item.status !== "pending") failed += 1;
        } catch {
          failed += 1;
        }
      }

      // 再批量处理待补全项（默认最多 5 条，避免一次性打爆 AI 接口）
      try {
        const queueResult = await processCaptureQueue();
        created += queueResult.created;
        failed += queueResult.failed;
        remaining = queueResult.remaining;
      } catch {
        // 队列处理异常：保持原样，让用户稍后再试
      }

      await load();

      if (created === 0 && failed === 0) {
        showToast("没有可补全的收词", "info");
      } else {
        const suffix = remaining > 0 ? `，仍有 ${remaining} 条待补全` : "";
        showToast(
          `补全完成：成功 ${created} 个，失败 ${failed} 个${suffix}`,
          failed > 0 ? "info" : "success"
        );
      }
    } finally {
      setRetryingAll(false);
    }
  }

  const pendingCount = items.filter((item) => item.status === "pending").length;
  const failedCount = items.filter((item) => item.status === "failed").length;
  const busy = busyId !== null || retryingAll;

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="btn-ghost flex-shrink-0 px-1.5 text-ink-soft" iconSize={20} />
          <div className="min-w-0 flex-1">
            <p className="section-title">Capture</p>
            <h1 className="font-display text-lg font-semibold leading-tight text-ink">收词箱</h1>
          </div>
          <Link href="/capture" className="btn-ghost flex-shrink-0 gap-1 px-2 text-xs">
            <Icon name="pen" size={15} />
            收词
          </Link>
        </div>
      </header>

      <main className="flex-1 space-y-4 px-4 py-4">
        {isOffline && (
          <div className="card flex items-start gap-2.5 border-amber/30 bg-amber-soft/60 p-3">
            <Icon name="clock" size={16} className="mt-0.5 flex-shrink-0 text-amber" />
            <p className="text-sm leading-relaxed text-ink-soft">
              <span className="font-medium text-amber">当前处于离线状态</span>
              ：无法调用 AI 补全，收词与删除不受影响。
            </p>
          </div>
        )}

        {recentDone && (
          <div className="card flex items-start justify-between gap-3 border-forest/30 bg-forest-soft/60 p-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <Icon name="check" size={16} className="mt-0.5 flex-shrink-0 text-forest" />
              <div className="min-w-0">
                <p className="break-words text-sm font-medium text-forest">
                  已入库：{recentDone.word}
                </p>
                <p className="mt-0.5 text-xs text-ink-faint">
                  收词项已转为正式词条，可以去复习了
                </p>
              </div>
            </div>
            <div className="flex flex-shrink-0 flex-col items-end gap-1">
              <Link
                href={`/words/${recentDone.wordId}`}
                className="flex items-center gap-0.5 whitespace-nowrap text-xs text-forest hover:underline"
              >
                查看词条
                <Icon name="arrow-right" size={13} />
              </Link>
              <button
                type="button"
                onClick={() => setRecentDone(null)}
                className="text-[0.75rem] text-ink-faint hover:text-ink"
              >
                关闭
              </button>
            </div>
          </div>
        )}

        {loadError && (
          <div className="card flex items-start gap-2.5 border-clay/30 bg-clay-soft p-3">
            <Icon name="x" size={16} className="mt-0.5 flex-shrink-0 text-clay" />
            <p className="text-sm text-clay">{loadError}</p>
          </div>
        )}

        {!loading && items.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-faint">
              <span className="tabular-nums">共 {items.length} 条</span>
              <span className="badge-due">待补全 {pendingCount}</span>
              <span className="badge-danger">失败 {failedCount}</span>
            </div>
            <button
              type="button"
              onClick={handleRetryAll}
              disabled={busy || isOffline}
              className="btn-primary px-4 py-2 text-xs disabled:opacity-50"
            >
              {retryingAll ? "补全中..." : "重试全部"}
            </button>
          </div>
        )}

        {loading ? (
          <LoadingState message="读取收词箱..." />
        ) : items.length === 0 ? (
          <EmptyState
            title="收词箱是空的"
            description="收到的词会先保存在这里，AI 补全成功后变成正式词条；断网或 AI 失败也不会丢词。"
            icon="inbox"
            action={
              <div className="flex items-center gap-2">
                <Link href="/capture" className="btn-primary">
                  <Icon name="pen" size={15} />
                  去收词
                </Link>
                <Link href="/" className="btn-secondary">
                  返回首页
                </Link>
              </div>
            }
          />
        ) : (
          <div className="space-y-2.5">
            {items.map((item) => (
              <CaptureItemCard
                key={item.id}
                item={item}
                busy={busyId === item.id || retryingAll}
                retryDisabled={isOffline}
                onRetry={handleRetry}
                onDelete={handleDelete}
              />
            ))}
          </div>
        )}

        <p className="pb-2 text-center text-[0.75rem] leading-relaxed text-ink-faint">
          补全失败的收词会保留原因，可重试、删除，或到
          <Link href="/add" className="mx-0.5 text-forest hover:underline">
            添加页
          </Link>
          手动补全。
        </p>
      </main>
    </div>
  );
}
