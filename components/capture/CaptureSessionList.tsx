"use client";

import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { CaptureStatusBadge, type CaptureDisplayStatus } from "@/components/capture/CaptureStatusBadge";

export interface SessionCaptureEntry {
  /** 收词箱条目 id（enrich 成功后条目会被删除，id 仍用于本页面展示） */
  captureId: string;
  text: string;
  status: CaptureDisplayStatus;
  /** 补全成功后的词条 id / 单词 */
  wordId?: string | null;
  word?: string | null;
  error?: string | null;
  /** 创建时处于离线状态（尚未尝试 AI 补全） */
  offline?: boolean;
}

interface CaptureSessionListProps {
  entries: SessionCaptureEntry[];
  onRetry: (captureId: string) => void;
  onDelete: (captureId: string) => void;
  onRetryAll: () => void;
  retryingAll?: boolean;
  canRetryAll: boolean;
}

const deleteButtonClass =
  "inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg font-medium text-ink-faint hover:bg-paper-deep hover:text-ink transition-colors";

/**
 * 「本次收词」列表：收词后立即出现（待补全），异步 AI 补全完成后变「已入库」，
 * 失败则保留失败态与原因，绝不显示成已成功。
 */
export function CaptureSessionList({
  entries,
  onRetry,
  onDelete,
  onRetryAll,
  retryingAll = false,
  canRetryAll,
}: CaptureSessionListProps) {
  const waiting = entries.filter((entry) => entry.status === "pending" || entry.status === "failed");

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="section-title">
          本次收词{entries.length > 0 ? ` · ${entries.length}` : ""}
        </h2>
        {canRetryAll && waiting.length > 0 && (
          <button
            type="button"
            onClick={onRetryAll}
            disabled={retryingAll}
            className="btn-secondary px-2.5 py-1 text-xs disabled:opacity-50"
          >
            <Icon name="refresh" size={15} />
            {retryingAll ? "补全中..." : `补全全部（${waiting.length}）`}
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="card px-4 py-5 text-center">
          <p className="text-sm text-ink-soft">
            收词会立即出现在这里，先保存到本地再慢慢补全
          </p>
          <p className="text-xs text-ink-faint mt-1">
            就算 AI 超时或断网，单词也不会丢
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {entries.map((entry) => (
            <div key={entry.captureId} className="card px-4 py-3 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <p className="font-display text-base text-ink break-words min-w-0">
                  {entry.word || entry.text}
                </p>
                <CaptureStatusBadge status={entry.status} />
              </div>

              {entry.status === "enriching" && (
                <p className="text-xs text-forest">正在让 AI 补全释义、例句...</p>
              )}
              {entry.status === "pending" && (
                <p className="text-xs text-amber">
                  {entry.offline
                    ? "离线：已保存到收词箱，联网后可补全"
                    : "已保存到收词箱，等待补全"}
                </p>
              )}
              {entry.status === "failed" && (
                <p className="text-xs text-clay break-words">
                  补全失败：{entry.error || "未知原因"}（仍保留在收词箱）
                </p>
              )}
              {entry.status === "done" && entry.wordId && (
                <p className="text-xs text-forest">已生成正式词条</p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {entry.status === "done" && entry.wordId && (
                  <Link
                    href={`/words/${entry.wordId}`}
                    className="btn-primary px-3 py-1.5 text-xs"
                  >
                    查看词条 <Icon name="arrow-right" size={15} />
                  </Link>
                )}
                {(entry.status === "pending" || entry.status === "failed") && (
                  <>
                    <button
                      type="button"
                      onClick={() => onRetry(entry.captureId)}
                      className="btn-secondary px-3 py-1.5 text-xs"
                    >
                      <Icon name="refresh" size={15} />
                      {entry.status === "failed" ? "重试" : "立即补全"}
                    </button>
                    <Link
                      href={`/add?word=${encodeURIComponent(entry.text)}&capture=${encodeURIComponent(entry.captureId)}`}
                      className="btn-secondary px-3 py-1.5 text-xs"
                    >
                      <Icon name="pen" size={15} />
                      手动补全
                    </Link>
                    <button
                      type="button"
                      onClick={() => onDelete(entry.captureId)}
                      className={deleteButtonClass}
                    >
                      <Icon name="trash" size={15} />
                      删除
                    </button>
                  </>
                )}
                {entry.status === "done" && (
                  <span className="text-[0.75rem] text-ink-faint">
                    已从收词箱移除，可在词库中复习
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="text-[0.75rem] text-ink-faint">
        收词已保存到本地，离开页面不会丢失。
        <Link
          href="/inbox"
          className="inline-flex items-center gap-0.5 text-forest hover:text-forest-deep transition-colors ml-1"
        >
          打开收词箱 <Icon name="arrow-right" size={12} />
        </Link>
      </p>
    </section>
  );
}
