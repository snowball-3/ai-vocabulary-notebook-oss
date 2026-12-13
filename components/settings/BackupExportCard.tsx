"use client";

import { useState, useSyncExternalStore } from "react";
import {
  buildBackupV2,
  downloadBackupFile,
  getLastExportedAt,
  markExportedAt,
} from "@/lib/backup";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";
import { daysSince, formatDateTime, noopSubscribe } from "./helpers";

/** 服务端渲染/首次水合时没有 localStorage，返回 null；水合后由客户端快照接管 */
function readPersistedLastExportedAt(): string | null {
  try {
    return getLastExportedAt();
  } catch {
    return null;
  }
}

const getServerLastExportedAt = () => null;

export function BackupExportCard() {
  const [exporting, setExporting] = useState(false);
  const [sessionExportedAt, setSessionExportedAt] = useState<string | null>(null);

  // localStorage 只能在客户端读取：用 useSyncExternalStore 避免水合不一致，也不写 lint 豁免
  const persistedExportedAt = useSyncExternalStore(
    noopSubscribe,
    readPersistedLastExportedAt,
    getServerLastExportedAt
  );
  const lastExportedAt = sessionExportedAt ?? persistedExportedAt;

  const days = daysSince(lastExportedAt);
  const isStale = days !== null && days >= 7;

  async function handleExport() {
    setExporting(true);
    try {
      const backup = await buildBackupV2();
      downloadBackupFile(backup);
      const exportedAt = new Date().toISOString();
      markExportedAt(exportedAt);
      setSessionExportedAt(exportedAt);
      const captureCount = backup.captureInbox?.length ?? 0;
      showToast(
        `已导出 ${backup.words.length} 个词条${captureCount > 0 ? `、${captureCount} 个待补全词` : ""}`,
        "success"
      );
    } catch {
      showToast("导出失败，请重试", "error");
    } finally {
      setExporting(false);
    }
  }

  return (
    <SettingsCard
      title="导出备份"
      description="导出 v2 JSON 备份文件，换设备或误删时可用于恢复"
      icon="arrow-right"
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button onClick={handleExport} disabled={exporting} className="btn-primary text-sm">
          <Icon name="arrow-right" size={15} />
          {exporting ? "导出中..." : "导出 JSON"}
        </button>
        {lastExportedAt ? (
          <span
            className={`text-xs ${
              isStale ? "font-medium text-clay" : "text-ink-faint"
            }`}
          >
            距上次导出 {days} 天{isStale ? "，建议尽快备份" : ""}
            <span className="block text-[0.75rem] font-normal text-ink-faint">
              上次：{formatDateTime(lastExportedAt)}
            </span>
          </span>
        ) : (
          <span className="text-xs text-ink-faint">尚未导出过备份</span>
        )}
      </div>

      <div className="rounded-lg border border-line bg-paper/60 p-3 text-xs leading-relaxed text-ink-soft">
        <p className="mb-1 font-medium text-ink">导出文件包含：</p>
        <ul className="list-disc list-inside space-y-0.5 text-ink-soft">
          <li>词条 words（全部字段，含来源 URL / 语境）</li>
          <li>设置 settings（主题 / 发音速度 / 复习间隔 / 提醒）</li>
          <li>打卡数据 streak · 复习事件 reviewEvents</li>
          <li>收词箱 captureInbox（尚未补全的词也一并导出）</li>
        </ul>
        <p className="mt-1.5 text-ink-faint">
          文件格式为 ai-vocabulary-notebook v2；导入时兼容旧版 v1 裸数组备份。
        </p>
        <p className="mt-1 text-ink-faint">
          注意：导入只合并词条与收词箱，settings / streak 仅随文件留档，不会覆盖本机设置。
        </p>
      </div>
    </SettingsCard>
  );
}
