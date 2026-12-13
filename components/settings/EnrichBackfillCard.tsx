"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WordEntry } from "@/lib/types";
import { ENRICHMENT_VERSION } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { enrichWordWithAi } from "@/lib/capture";
import { Icon } from "@/components/ui/Icon";
import { showToast } from "@/components/Toast";
import { SettingsCard } from "@/components/settings/SettingsCard";

/** 单次最多处理多少个，避免一次消耗太多 AI 额度 */
const BACKFILL_BATCH_SIZE = 20;
/** 两次补全之间的间隔：服务端对 AI 补全接口有 30 次/分钟限流 */
const BACKFILL_INTERVAL_MS = 1_200;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 待补全：旧版 AI 内容（enrichmentVersion 低于当前版本），且当前不是"补全中" */
function needsBackfill(word: WordEntry): boolean {
  return (
    (word.enrichmentVersion ?? 0) < ENRICHMENT_VERSION &&
    word.enrichmentStatus !== "pending"
  );
}

/**
 * 「旧词补全」：把旧版词条批量升级到当前版本内容
 * （词根 / 补充义项 / 音标 / 词族 / 短语 / 多例句）。顺序执行 + 间隔，防止触发服务端限流。
 */
export function EnrichBackfillCard() {
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [batchTotal, setBatchTotal] = useState(0);
  const [successCount, setSuccessCount] = useState(0);
  const [failCount, setFailCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const stopRef = useRef(false);

  const refreshCount = useCallback(async () => {
    try {
      const all = await storage.getAllWords();
      if (!mountedRef.current) return;
      setPendingCount(all.filter(needsBackfill).length);
    } catch {
      if (mountedRef.current) setPendingCount(null);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void (async () => {
      await refreshCount();
    })();
    return () => {
      mountedRef.current = false;
      stopRef.current = true;
    };
  }, [refreshCount]);

  async function handleRun() {
    if (running) return;
    setRunning(true);
    setError(null);
    setProgress(0);
    setBatchTotal(0);
    setSuccessCount(0);
    setFailCount(0);
    stopRef.current = false;

    let stopped = false;
    try {
      const all = await storage.getAllWords();
      const targets = all.filter(needsBackfill).slice(0, BACKFILL_BATCH_SIZE);
      if (!mountedRef.current) return;
      setBatchTotal(targets.length);

      if (targets.length === 0) {
        showToast("没有需要补全的旧词", "info");
        return;
      }

      let okCount = 0;
      let failCount = 0;
      for (let index = 0; index < targets.length; index += 1) {
        if (stopRef.current || !mountedRef.current) {
          stopped = true;
          break;
        }
        if (mountedRef.current) setProgress(index + 1);
        try {
          const result = await enrichWordWithAi(targets[index].id);
          if (result.ok) okCount += 1;
          else failCount += 1;
        } catch {
          failCount += 1;
        }
        if (mountedRef.current) {
          setSuccessCount(okCount);
          setFailCount(failCount);
        }
        // 最后一个不需要再等
        if (index < targets.length - 1 && !stopRef.current) {
          await delay(BACKFILL_INTERVAL_MS);
        }
      }

      if (!mountedRef.current) return;
      const prefix = stopped ? "已停止" : "补全完成";
      showToast(
        `${prefix}：成功 ${okCount} 个，失败 ${failCount} 个`,
        failCount > 0 ? "info" : "success"
      );
      await refreshCount();
    } catch {
      if (mountedRef.current) {
        setError("补全过程中出错，请稍后重试");
        showToast("补全过程中出错，请稍后重试", "error");
      }
      // 失败后也重新统计，让「待补全 N 个」反映真实进度
      await refreshCount();
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  }

  function handleStop() {
    stopRef.current = true;
  }

  return (
    <SettingsCard
      title="旧词补全"
      description="把旧版词条升级到新内容：词根 / 补充义项 / 音标 / 词族 / 短语 / 多例句"
      icon="spark"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-ink-soft">
            {pendingCount === null
              ? "读取中…"
              : pendingCount === 0
                ? "已全部补全"
                : `待补全 ${pendingCount} 个`}
          </p>
          {pendingCount !== null && pendingCount > 0 && (
            <span className="text-[0.6875rem] text-ink-faint">每次最多 {BACKFILL_BATCH_SIZE} 个</span>
          )}
        </div>

        {running && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[0.75rem] text-ink-faint">
              <span className="tabular-nums">
                进度 {progress} / {batchTotal || BACKFILL_BATCH_SIZE}
              </span>
              <span className="tabular-nums text-ink-soft">
                成功 {successCount} · 失败 {failCount}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-paper-deep">
              <div
                className="h-full rounded-full bg-forest transition-all"
                style={{
                  width: `${
                    batchTotal > 0 ? Math.round((progress / batchTotal) * 100) : 0
                  }%`,
                }}
              />
            </div>
          </div>
        )}

        {error && <p className="text-[0.75rem] text-clay">{error}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRun}
            disabled={running || pendingCount === null || pendingCount === 0}
            className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
          >
            <Icon name="refresh" size={15} />
            {running ? "补全中…" : `补全 ${BACKFILL_BATCH_SIZE} 个`}
          </button>
          {running && (
            <button
              type="button"
              onClick={handleStop}
              className="rounded-lg border border-clay/30 px-3 py-1.5 text-xs font-medium text-clay transition-colors hover:bg-clay-soft"
            >
              停止
            </button>
          )}
        </div>

        <p className="text-[0.6875rem] leading-relaxed text-ink-faint">
          每次最多处理 {BACKFILL_BATCH_SIZE} 个、间隔约 1.2 秒（避免触发 AI 接口限流），会消耗 AI 额度；
          补全后可看到词根/词源、常见义项、缺失音标、词族、短语与多条例句。「停止」只停止后续排队，不会取消正在进行的请求。
        </p>
      </div>
    </SettingsCard>
  );
}
