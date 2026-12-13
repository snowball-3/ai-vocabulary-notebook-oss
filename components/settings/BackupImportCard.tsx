"use client";

import { useRef, useState } from "react";
import {
  applyBackupImport,
  parseBackupJson,
  type BackupImportResult,
  type ParseBackupResult,
} from "@/lib/backup";
import { showToast } from "@/components/Toast";
import { markFullSyncNeeded } from "@/lib/sync/dirty";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";
import { copyText, formatDateTime } from "./helpers";

type ImportPreview = Extract<ParseBackupResult, { ok: true }>;

const MAX_BACKUP_FILE_BYTES = 20 * 1024 * 1024;

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("READ_ERROR"));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("READ_ERROR"));
    reader.readAsText(file);
  });
}

interface BackupImportCardProps {
  /** 导入完成后通知父级刷新快照 / 收词箱等数据 */
  onImported?: () => void;
}

/** failed[].index：词条用 words 索引；收词箱失败用 words.length + 序号（见 lib/backup.ts） */
function failedItemLabel(
  item: BackupImportResult["failed"][number],
  wordCountAtImport: number
): string {
  if (item.index >= wordCountAtImport) {
    return `收词箱第 ${item.index - wordCountAtImport + 1} 项`;
  }
  return `第 ${item.index + 1} 条词条`;
}

function formatFailedItem(
  item: BackupImportResult["failed"][number],
  wordCountAtImport: number
): string {
  return `${failedItemLabel(item, wordCountAtImport)}${item.word ? `「${item.word}」` : ""}：${
    item.reason
  }`;
}

export function BackupImportCard({ onImported }: BackupImportCardProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  // 确认导入时的词条数：用于把 failed[].index 翻译成「第几条词条 / 收词箱第几项」
  const [wordCountAtImport, setWordCountAtImport] = useState(0);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // 清空 input，保证同一个文件可以再次选择
    e.target.value = "";
    if (!file) return;

    setReading(true);
    setError(null);
    setResult(null);
    setPreview(null);

    try {
      if (file.size > MAX_BACKUP_FILE_BYTES) {
        setError("文件超过 20MB，可能不是有效的备份文件");
        return;
      }
      const text = await readFileAsText(file);
      const parsed = parseBackupJson(text);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      setPreview(parsed);
    } catch {
      setError("读取文件失败，请重试或换一个文件");
    } finally {
      setReading(false);
    }
  }

  async function handleConfirmImport() {
    if (!preview) return;
    setImporting(true);
    setError(null);
    try {
      const res = await applyBackupImport(preview.data);
      // 导入属于整库级改动：标记下一次同步做 full push（多端把导入结果带出去）
      markFullSyncNeeded();
      setWordCountAtImport(preview.data.words.length);
      setResult(res);
      setPreview(null);
      if (res.failed.length > 0) {
        showToast(`导入完成，${res.failed.length} 条失败，可复制失败清单`, "info");
      } else {
        showToast(`导入完成：新增 ${res.added}，更新 ${res.updated}`, "success");
      }
      onImported?.();
    } catch (err) {
      // applyBackupImport 在「导入前快照创建失败」等整体中止时会 throw，此时词库未被改动
      const reason = err instanceof Error && err.message ? err.message : "导入失败，请重试";
      setError(`导入未完成：${reason}`);
    } finally {
      setImporting(false);
    }
  }

  async function handleCopyFailed() {
    if (!result || result.failed.length === 0) return;
    const text = result.failed
      .map((item) => formatFailedItem(item, wordCountAtImport))
      .join("\n");
    const ok = await copyText(text);
    showToast(ok ? "失败清单已复制" : "复制失败，请手动选择文本复制", ok ? "success" : "error");
  }

  const wordCount = preview?.data.words.length ?? 0;
  const captureCount = preview?.data.captureInbox?.length ?? 0;

  return (
    <SettingsCard
      title="导入备份"
      description="从 JSON 备份文件导入词条，先预览再确认写入；导入前会自动创建当前词库快照（可在下方「快照」恢复）"
      icon="plus"
    >
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        onChange={handleFileChange}
        className="hidden"
        suppressHydrationWarning
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => fileRef.current?.click()}
          disabled={reading || importing}
          className="btn-secondary text-sm"
        >
          <Icon name="plus" size={15} />
          {reading ? "解析中..." : preview ? "重新选择文件" : "选择备份文件"}
        </button>
        <span className="text-xs text-ink-faint">支持 v2 备份文件与旧版 v1 裸数组</span>
      </div>

      {error && (
        <div className="mt-3 break-words rounded-lg border border-clay/30 bg-clay-soft p-3 text-sm text-clay">
          {error}
        </div>
      )}

      {preview && (
        <div className="mt-3 rounded-lg border border-forest/30 bg-forest-soft/60 p-3 text-sm">
          <p className="mb-1 flex items-center gap-1.5 font-medium text-forest">
            <Icon name="check" size={15} />
            已解析备份，请确认后导入
          </p>
          <div className="space-y-0.5 text-xs text-ink-soft">
            <p>格式：{preview.source === "v2" ? "v2 备份文件" : "v1 裸数组（将自动转换为 v2）"}</p>
            <p>
              词条：{wordCount} 个{preview.data.captureInbox ? `　收词箱：${captureCount} 个` : ""}
            </p>
            {preview.data.exportedAt && <p>导出时间：{formatDateTime(preview.data.exportedAt)}</p>}
          </div>

          {preview.warnings.length > 0 && (
            <div className="mt-2 text-xs text-amber">
              <p className="font-medium">兼容提示（{preview.warnings.length}）：</p>
              <ul className="list-disc list-inside max-h-24 space-y-0.5 overflow-y-auto break-words">
                {preview.warnings.slice(0, 10).map((warning, i) => (
                  <li key={i}>{warning}</li>
                ))}
              </ul>
              {preview.warnings.length > 10 && (
                <p className="text-ink-faint">…另有 {preview.warnings.length - 10} 条提示</p>
              )}
            </div>
          )}

          <p className="mt-2 text-[0.75rem] leading-relaxed text-ink-faint">
            导入前会自动创建当前词库快照（可在下方「快照」中恢复）。本地设置与打卡数据不参与导入，
            仅随导出文件保存，避免覆盖本机配置。
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              onClick={handleConfirmImport}
              disabled={importing}
              className="btn-primary py-1.5 text-sm"
            >
              {importing ? "导入中..." : "确认导入"}
            </button>
            <button
              onClick={() => setPreview(null)}
              disabled={importing}
              className="btn-secondary py-1.5 text-sm"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {result && (
        <div
          className={`mt-3 rounded-lg border p-3 text-sm ${
            result.failed.length > 0
              ? "border-amber/30 bg-amber-soft/60"
              : "border-forest/30 bg-forest-soft/60"
          }`}
        >
          <p
            className={`mb-1 flex items-center gap-1.5 font-medium ${
              result.failed.length > 0 ? "text-amber" : "text-forest"
            }`}
          >
            <Icon name={result.failed.length > 0 ? "x" : "check"} size={15} />
            导入完成
          </p>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-ink-soft">
            <p>新增：{result.added} 个</p>
            <p>更新：{result.updated} 个</p>
            <p>跳过：{result.skipped} 个</p>
            <p>收词箱新增：{result.captureAdded} 个</p>
          </div>
          <p className="mt-1 text-[0.75rem] text-ink-faint">
            导入前的快照已自动创建，可在下方「快照」中恢复；本地设置与打卡数据未改动；
            已标记多端同步，稍后会自动上传。
          </p>

          {result.failed.length > 0 && (
            <div className="mt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-clay">
                  失败 {result.failed.length} 条（不影响其他词条导入）
                </p>
                <button
                  onClick={handleCopyFailed}
                  className="text-xs font-medium text-forest hover:underline"
                >
                  复制失败清单
                </button>
              </div>
              <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto text-xs text-clay">
                {result.failed.map((item) => (
                  <li key={`${item.index}-${item.word ?? ""}`} className="break-words">
                    {formatFailedItem(item, wordCountAtImport)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </SettingsCard>
  );
}
