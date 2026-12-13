"use client";

import { useEffect, useState } from "react";
import { storage } from "@/lib/storage/indexeddb";
import { buildAnkiTsv, buildWordsCsv, buildWordsMarkdown, exportFileName } from "@/lib/export";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";

type ExportKind = "csv" | "anki" | "md";

const EXPORT_MIME: Record<ExportKind, string> = {
  csv: "text/csv;charset=utf-8",
  anki: "text/plain;charset=utf-8",
  md: "text/markdown;charset=utf-8",
};

/** 浏览器下载纯文本文件（调用方负责 BOM / 编码） */
function downloadTextFile(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface ExportCardProps {
  /** 父级在导入 / 删除等操作后自增，用于刷新词条数 */
  refreshKey?: number;
}

/**
 * 词表导出卡：CSV（表格软件）与 Anki 文本导入（TSV）。
 * 与「导出备份」区分：这里只导出词条字段，不含设置 / 复习事件 / 收词箱。
 */
export function ExportCard({ refreshKey = 0 }: ExportCardProps) {
  const [wordCount, setWordCount] = useState<number | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<ExportKind | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const words = await storage.getAllWords();
        if (!alive) return;
        setWordCount(words.length);
        setLoadFailed(false);
      } catch {
        if (!alive) return;
        setWordCount(null);
        setLoadFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [refreshKey]);

  async function handleExport(kind: ExportKind) {
    if (busy) return;
    setBusy(kind);
    try {
      // 导出时重新读取，避免用挂载时的旧快照
      const words = await storage.getAllWords();
      if (words.length === 0) {
        setWordCount(0);
        showToast("词库还是空的，先去收几个词再导出", "info");
        return;
      }
      const filename = exportFileName(kind);
      if (kind === "csv") {
        // CSV 加 UTF-8 BOM，Excel / Numbers 打开中文不乱码
        downloadTextFile(`\uFEFF${buildWordsCsv(words)}`, filename, EXPORT_MIME.csv);
      } else if (kind === "md") {
        downloadTextFile(buildWordsMarkdown(words), filename, EXPORT_MIME.md);
      } else {
        downloadTextFile(buildAnkiTsv(words), filename, EXPORT_MIME.anki);
      }
      setWordCount(words.length);
      showToast(
        kind === "csv"
          ? `已导出 ${words.length} 个词条（CSV）`
          : kind === "md"
            ? `已导出 ${words.length} 个词条（Markdown）`
            : `已导出 ${words.length} 个词条（Anki 文本）`,
        "success"
      );
    } catch {
      showToast("导出失败，请重试", "error");
    } finally {
      setBusy(null);
    }
  }

  // 只禁用「确认空词库」或正在导出；词条数还没读到时仍允许点击（点击时会重新读取）
  const disabled = wordCount === 0 || busy !== null;
  const countText =
    wordCount === null
      ? loadFailed
        ? "词条数读取失败"
        : "读取词条中…"
      : `词库共 ${wordCount.toLocaleString("zh-CN")} 个词条`;

  return (
    <SettingsCard
      title="导出词表"
      description="导出为 CSV / Anki 文本 / Markdown，方便在表格软件、Anki 或笔记库里复习"
      icon="cards"
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm text-ink-soft">{countText}</span>
        {wordCount === 0 && <span className="badge-warn">词库是空的</span>}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => handleExport("csv")}
          disabled={disabled}
          className="btn-primary text-sm"
        >
          <Icon name="arrow-right" size={15} />
          {busy === "csv" ? "导出中..." : "导出 CSV"}
        </button>
        <button
          type="button"
          onClick={() => handleExport("anki")}
          disabled={disabled}
          className="btn-secondary text-sm"
        >
          <Icon name="cards" size={15} />
          {busy === "anki" ? "导出中..." : "导出 Anki（TSV）"}
        </button>
        <button
          type="button"
          onClick={() => handleExport("md")}
          disabled={disabled}
          className="btn-secondary text-sm"
        >
          <Icon name="edit" size={15} />
          {busy === "md" ? "导出中..." : "导出 Markdown"}
        </button>
      </div>

      <div className="mt-3 rounded-lg border border-line bg-paper/60 p-3 text-xs leading-relaxed text-ink-soft">
        <p className="mb-1 font-medium text-ink">用法</p>
        <ul className="list-inside list-disc space-y-0.5">
          <li>CSV：Excel / Numbers / 表格软件可直接打开（已加 UTF-8 BOM，中文不乱码）。</li>
          <li>
            Anki：桌面版「文件 → 导入」选择导出的 .txt（文本文件），字段分隔符选{" "}
            <span className="text-ink">Tab</span>，勾选「允许 HTML」；三列依次是 Front / Back / Tags，
            可新建牌组与笔记类型。
          </li>
          <li>需要含设置 / 复习事件 / 收词箱的完整备份时，请用下方「导出备份」JSON。</li>
          <li>
            Markdown：直接丢进 Obsidian / 笔记库，每个词一个 <span className="text-ink">##</span> 小节，
            字段带粗体标签；场景标签以 📌 附在例句行尾。
          </li>
        </ul>
      </div>
    </SettingsCard>
  );
}
