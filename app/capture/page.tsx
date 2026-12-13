"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  MAX_CAPTURE_TEXT_LENGTH,
  MAX_CONTEXT_LENGTH,
  countPendingCaptures,
  enrichCaptureItem,
  enqueueCapture,
  isValidCaptureText,
  normalizeCaptureText,
  retryCaptureItem,
} from "@/lib/capture";
import { storage } from "@/lib/storage/indexeddb";
import { lookupDict } from "@/lib/dict";
import { useIsOnline } from "@/lib/use-online";
import { Icon } from "@/components/ui/Icon";
import { BackButton } from "@/components/ui/BackButton";
import { showToast } from "@/components/Toast";
import { BookmarkletHelp } from "@/components/capture/BookmarkletHelp";
import {
  CaptureSessionList,
  type SessionCaptureEntry,
} from "@/components/capture/CaptureSessionList";

/** 词典命中的收词：词条已入库，只剩 AI 补例句（不再占用收词箱） */
interface DictionaryCaptureEntry {
  captureId: string;
  word: string;
  wordId: string | null;
  state: "enriching" | "ready" | "enrich-failed";
  error?: string | null;
}

const DICT_ENTRY_BADGES: Record<
  DictionaryCaptureEntry["state"],
  { label: string; className: string }
> = {
  enriching: { label: "AI 补全中", className: "badge-due" },
  ready: { label: "已入库", className: "badge-ok" },
  "enrich-failed": { label: "例句待补全", className: "badge-warn" },
};

function dictionaryEntryMessage(state: DictionaryCaptureEntry["state"]): string {
  if (state === "enriching") return "词典命中 · 已入库（AI 补全中）";
  if (state === "ready") return "已入库：释义/音标来自本地词典，例句已由 AI 补全";
  return "已入库，例句补全失败（可在词条页重试）";
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

interface CapturePrefill {
  text: string;
  sourceUrl: string;
}

/**
 * 解析书签脚本的 `#text=`（也兼容 `?text=`）与可选的来源 URL。
 * 只读取、不修改历史；清理由调用方负责。
 */
function readCapturePrefill(): CapturePrefill {
  let rawText = "";
  let rawSource = "";

  const hash = window.location.hash.replace(/^#/, "");
  if (hash) {
    const hashParams = new URLSearchParams(hash);
    const hashText = hashParams.get("text");
    if (hashText !== null) {
      rawText = hashText;
      rawSource = hashParams.get("src") ?? hashParams.get("source") ?? "";
    } else if (!hash.includes("=")) {
      // 兼容 /capture#abandon 这种省略 key 的写法
      rawText = hash;
    }
  }

  const searchParams = new URLSearchParams(window.location.search);
  if (!rawText) {
    rawText = searchParams.get("text") ?? "";
    rawSource = rawSource || (searchParams.get("src") ?? "");
  }

  const text = normalizeCaptureText(safeDecode(rawText)).slice(0, MAX_CAPTURE_TEXT_LENGTH);
  const decodedSource = safeDecode(rawSource).trim();
  return {
    text,
    sourceUrl: /^https?:\/\//i.test(decodedSource) ? decodedSource : "",
  };
}

function upsertEntry(prev: SessionCaptureEntry[], next: SessionCaptureEntry): SessionCaptureEntry[] {
  const index = prev.findIndex((entry) => entry.captureId === next.captureId);
  if (index === -1) return [next, ...prev];
  const merged = [...prev];
  merged[index] = { ...merged[index], ...next };
  return merged;
}

export default function CapturePage() {
  const isOffline = !useIsOnline();
  const [text, setText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [contextExcerpt, setContextExcerpt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [enqueueing, setEnqueueing] = useState(false);
  const [entries, setEntries] = useState<SessionCaptureEntry[]>([]);
  const [dictionaryEntries, setDictionaryEntries] = useState<DictionaryCaptureEntry[]>([]);
  const [duplicateNotice, setDuplicateNotice] = useState<{ wordId: string; text: string } | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [retryingAll, setRetryingAll] = useState(false);
  const prefillAppliedRef = useRef(false);
  /** 已先行命中词典的 captureId（用于把 enrich 结果归到「本次入库」而不是收词箱） */
  const dictionaryIdsRef = useRef<Set<string>>(new Set());

  // 读取书签脚本/深链带来的文本，并立即从地址栏清除（避免敏感文本留在历史/日志里）
  useEffect(() => {
    if (prefillAppliedRef.current) return;
    prefillAppliedRef.current = true;
    void (async () => {
      const prefill = readCapturePrefill();
      if (prefill.text) setText(prefill.text);
      if (prefill.sourceUrl) setSourceUrl(prefill.sourceUrl);
      if (window.location.hash || window.location.search) {
        window.history.replaceState(null, "", window.location.pathname);
      }
    })();
  }, []);

  // 首屏加载收词箱待补全数量
  useEffect(() => {
    void (async () => {
      try {
        setPendingCount(await countPendingCaptures());
      } catch {
        // 数据层不可用时只是不显示角标，不影响收词
      }
    })();
  }, []);

  async function refreshPending() {
    try {
      setPendingCount(await countPendingCaptures());
    } catch {
      // 忽略角标刷新失败
    }
  }

  async function handleClipboardPaste() {
    if (!navigator.clipboard?.readText) {
      showToast("当前浏览器不支持读取剪贴板，请手动粘贴", "error");
      return;
    }
    try {
      const pasted = (await navigator.clipboard.readText()).trim();
      if (!pasted) {
        showToast("剪贴板是空的", "info");
        return;
      }
      setText(normalizeCaptureText(pasted).slice(0, MAX_CAPTURE_TEXT_LENGTH));
      setFormError(null);
      showToast("已填入剪贴板内容，点「收词」保存", "success");
    } catch {
      showToast("无法读取剪贴板，请手动粘贴（iOS 请长按输入框粘贴）", "error");
    }
  }

  async function runEnrich(captureId: string, mode: "enrich" | "retry") {
    const isDictionaryEntry = dictionaryIdsRef.current.has(captureId);
    setEntries((prev) =>
      prev.map((entry) =>
        entry.captureId === captureId ? { ...entry, status: "enriching", error: null } : entry
      )
    );
    try {
      const result = mode === "retry" ? await retryCaptureItem(captureId) : await enrichCaptureItem(captureId);
      if (result.ok && (isDictionaryEntry || result.source === "dictionary")) {
        // 词典命中：词条已入库、收词项已删除，只剩 AI 例句补全的成败
        dictionaryIdsRef.current.delete(captureId);
        const enriched = result.enriched !== false;
        setDictionaryEntries((prev) => {
          const next: DictionaryCaptureEntry = {
            captureId,
            word: result.word.word,
            wordId: result.word.id,
            state: enriched ? "ready" : "enrich-failed",
            error: result.enrichError ?? null,
          };
          const exists = prev.some((entry) => entry.captureId === captureId);
          return exists
            ? prev.map((entry) => (entry.captureId === captureId ? next : entry))
            : [next, ...prev];
        });
        setEntries((prev) => prev.filter((entry) => entry.captureId !== captureId));
        showToast(
          enriched ? `已入库：${result.word.word}` : "已入库，例句补全失败（可在词条页重试）",
          enriched ? "success" : "info"
        );
      } else if (result.ok) {
        setEntries((prev) =>
          prev.map((entry) =>
            entry.captureId === captureId
              ? {
                  ...entry,
                  status: "done",
                  wordId: result.word.id,
                  word: result.word.word,
                  error: null,
                }
              : entry
          )
        );
        showToast(`已入库：${result.word.word}`, "success");
      } else {
        // 失败：离线时数据层保留 pending（不算失败），真正的失败才标 failed
        dictionaryIdsRef.current.delete(captureId);
        setDictionaryEntries((prev) => prev.filter((entry) => entry.captureId !== captureId));
        const stillPending = result.item.status === "pending";
        setEntries((prev) =>
          upsertEntry(prev, {
            captureId,
            text: result.item.text,
            status: stillPending ? "pending" : "failed",
            error: result.error,
            offline: stillPending,
          })
        );
        showToast(
          stillPending ? "当前离线，已保留在收词箱等待补全" : "补全失败，已保留在收词箱（可重试）",
          stillPending ? "info" : "error"
        );
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message === "NOT_FOUND"
          ? "收词项已不存在（可能已在其他页面补全或删除）"
          : error instanceof Error
            ? error.message
            : "未知错误";
      dictionaryIdsRef.current.delete(captureId);
      setDictionaryEntries((prev) => prev.filter((entry) => entry.captureId !== captureId));
      setEntries((prev) =>
        prev.map((entry) =>
          entry.captureId === captureId ? { ...entry, status: "failed", error: message } : entry
        )
      );
      showToast("补全失败，已保留在收词箱（可重试）", "error");
    }
    await refreshPending();
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (enqueueing) return;

    const normalized = normalizeCaptureText(text);
    if (!isValidCaptureText(normalized)) {
      setFormError(`请输入 1–${MAX_CAPTURE_TEXT_LENGTH} 个字符，且至少包含一个英文字母`);
      return;
    }
    setFormError(null);
    setDuplicateNotice(null);
    setEnqueueing(true);
    try {
      const result = await enqueueCapture({
        text: normalized,
        sourceUrl: sourceUrl.trim() ? sourceUrl.trim() : null,
        contextExcerpt: contextExcerpt.trim()
          ? contextExcerpt.trim().slice(0, MAX_CONTEXT_LENGTH)
          : null,
      });

      // 词库已存在：不新增、不调 AI，给出详情入口
      if (result.duplicateWordId) {
        setDuplicateNotice({ wordId: result.duplicateWordId, text: normalized });
        setText("");
        showToast("该单词已在词库中", "info");
        return;
      }

      const item = result.item;
      setText("");
      setContextExcerpt("");

      // 在线时先看本地词典：命中则立即以词典事实入库，再由 AI 补例句
      let dictionaryPreview: Awaited<ReturnType<typeof lookupDict>> = null;
      if (!isOffline) {
        try {
          dictionaryPreview = await lookupDict(item.text);
        } catch {
          dictionaryPreview = null;
        }
      }

      if (dictionaryPreview) {
        dictionaryIdsRef.current.add(item.id);
        setDictionaryEntries((prev) => [
          {
            captureId: item.id,
            word: dictionaryPreview.word || item.text,
            wordId: null,
            state: "enriching",
            error: null,
          },
          ...prev,
        ]);
        showToast("词典命中 · 已入库（AI 补全中）", "info");
      } else {
        setEntries((prev) =>
          upsertEntry(prev, {
            captureId: item.id,
            text: item.text,
            status: "pending",
            offline: isOffline,
          })
        );
      }

      await refreshPending();

      if (isOffline) {
        showToast("已保存到收词箱（离线），联网后可补全", "info");
      } else {
        if (!dictionaryPreview) showToast("已收词，正在生成词条...", "info");
        // 收词已落盘，这里不阻塞 UI：后台补全，完成后再更新状态
        void runEnrich(item.id, "enrich");
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message === "INVALID_CAPTURE"
          ? "内容不合法：请输入 1–120 个字符且包含英文单词"
          : "收词保存失败，请重试";
      setFormError(message);
      showToast(message, "error");
    } finally {
      setEnqueueing(false);
    }
  }

  function handleRetryEntry(captureId: string) {
    if (isOffline) {
      showToast("当前离线，联网后再补全", "info");
      return;
    }
    const entry = entries.find((item) => item.captureId === captureId);
    if (!entry) return;
    void runEnrich(captureId, entry.status === "failed" ? "retry" : "enrich");
  }

  async function handleRetryAllSession() {
    if (isOffline) {
      showToast("当前离线，联网后再补全", "info");
      return;
    }
    const targets = entries.filter(
      (entry) => entry.status === "pending" || entry.status === "failed"
    );
    if (targets.length === 0) return;
    setRetryingAll(true);
    try {
      for (const target of targets) {
        await runEnrich(target.captureId, target.status === "failed" ? "retry" : "enrich");
      }
    } finally {
      setRetryingAll(false);
    }
  }

  async function handleDeleteEntry(captureId: string) {
    try {
      await storage.deleteCaptureItem(captureId);
      setEntries((prev) => prev.filter((entry) => entry.captureId !== captureId));
      showToast("已从收词箱删除", "info");
      await refreshPending();
    } catch {
      showToast("删除失败，请重试", "error");
    }
  }

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="px-5 py-3 flex items-center gap-3">
          <BackButton
            className="btn-ghost -ml-1.5 px-1.5 flex-shrink-0"
            iconSize={18}
          />
          <h1 className="font-display text-lg leading-tight text-ink flex-1 min-w-0 truncate">
            收词
          </h1>
          <Link href="/inbox" className="btn-ghost text-xs px-2 gap-1.5 flex-shrink-0">
            <Icon name="inbox" size={16} />
            <span className="hidden min-[360px]:inline">收词箱</span>
            {pendingCount > 0 && <span className="badge-warn tabular-nums">{pendingCount}</span>}
          </Link>
        </div>
      </header>

      <main className="flex-1 px-4 py-4 space-y-4">
        {isOffline && (
          <div className="bg-amber-soft border border-line rounded-xl px-3.5 py-2.5 text-sm text-amber flex items-start gap-2">
            <Icon name="clock" size={16} className="flex-shrink-0 mt-0.5" />
            <span>当前处于离线状态：收词仍会立即保存到本地收词箱，联网后再补全。</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="card p-4 space-y-3">
          <div>
            <label
              htmlFor="capture-text"
              className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-ink-faint"
            >
              要收的单词或短语
            </label>
            <div className="flex gap-2 mt-1.5">
              <input
                id="capture-text"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  if (formError) setFormError(null);
                }}
                maxLength={MAX_CAPTURE_TEXT_LENGTH}
                placeholder="输入英文单词或短语..."
                className="input flex-1 min-w-0 font-display text-base"
                autoFocus
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                suppressHydrationWarning
                disabled={enqueueing}
              />
              <button
                type="submit"
                disabled={enqueueing || !text.trim()}
                className="btn-primary whitespace-nowrap flex-shrink-0"
              >
                {enqueueing ? "保存中..." : "收词"}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 mt-2">
              <button
                type="button"
                onClick={handleClipboardPaste}
                disabled={enqueueing}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium bg-paper-deep text-ink-soft hover:bg-amber-soft hover:text-amber transition-colors disabled:opacity-50"
              >
                <Icon name="inbox" size={15} />
                从剪贴板粘贴
              </button>
              <span className="text-[0.75rem] text-ink-faint tabular-nums flex-shrink-0">
                {text.length}/{MAX_CAPTURE_TEXT_LENGTH}
              </span>
            </div>
            {formError && (
              <p className="text-xs text-clay mt-1.5">{formError}</p>
            )}
          </div>

          <details className="text-xs text-ink-soft border-t border-line pt-3">
            <summary className="cursor-pointer select-none text-ink-soft hover:text-ink transition-colors">
              添加来源 URL / 语境（可选）
              {(sourceUrl.trim() || contextExcerpt.trim()) && (
                <span className="badge-ok ml-1.5">已填写</span>
              )}
            </summary>
            <div className="mt-2.5 space-y-2">
              <input
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                placeholder="https://x.com/...（可选）"
                className="input"
                inputMode="url"
                autoComplete="off"
                suppressHydrationWarning
              />
              <textarea
                value={contextExcerpt}
                onChange={(event) => setContextExcerpt(event.target.value)}
                maxLength={MAX_CONTEXT_LENGTH}
                rows={2}
                placeholder="选中单词所在的那句话（可选，最多 280 字符）"
                className="input resize-none"
                suppressHydrationWarning
              />
              <p className="text-[0.75rem] text-ink-faint leading-relaxed">
                来源与语境会随词条一起保存，方便以后回忆当时场景。
              </p>
            </div>
          </details>
        </form>

        {duplicateNotice && (
          <div className="bg-amber-soft border border-line rounded-xl px-3.5 py-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink break-words">
                「{duplicateNotice.text}」已在词库中，未重复添加
              </p>
              <p className="text-xs text-ink-soft mt-1">
                这次没有调用 AI，可以直接查看已有词条
              </p>
            </div>
            <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
              <Link
                href={`/words/${duplicateNotice.wordId}`}
                className="inline-flex items-center gap-1 text-xs font-medium text-forest hover:text-forest-deep transition-colors whitespace-nowrap"
              >
                查看词条 <Icon name="arrow-right" size={13} />
              </Link>
              <button
                type="button"
                onClick={() => setDuplicateNotice(null)}
                className="text-[0.75rem] text-ink-faint hover:text-ink transition-colors"
              >
                关闭
              </button>
            </div>
          </div>
        )}

        {dictionaryEntries.length > 0 && (
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">本次入库 · {dictionaryEntries.length}</h2>
              <span className="text-[0.75rem] uppercase tracking-[0.14em] text-ink-faint flex-shrink-0">
                词典命中
              </span>
            </div>
            <div className="space-y-2">
              {dictionaryEntries.map((entry) => {
                const badge = DICT_ENTRY_BADGES[entry.state];
                return (
                  <div key={entry.captureId} className="card px-4 py-3 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-display text-base text-ink break-words min-w-0">
                        {entry.word}
                      </p>
                      <span className={`${badge.className} flex-shrink-0 whitespace-nowrap`}>
                        {badge.label}
                      </span>
                    </div>
                    <p className="text-xs text-ink-soft break-words leading-relaxed">
                      {dictionaryEntryMessage(entry.state)}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {entry.wordId && (
                        <Link
                          href={`/words/${entry.wordId}`}
                          className="btn-primary px-3 py-1.5 text-xs"
                        >
                          查看词条 <Icon name="arrow-right" size={13} />
                        </Link>
                      )}
                      {entry.state === "enrich-failed" && entry.wordId && (
                        <span className="text-[0.75rem] text-amber">打开词条点「重试补全」</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <CaptureSessionList
          entries={entries}
          onRetry={handleRetryEntry}
          onDelete={handleDeleteEntry}
          onRetryAll={handleRetryAllSession}
          retryingAll={retryingAll}
          canRetryAll={!isOffline}
        />

        <BookmarkletHelp />

        <p className="text-center text-[0.75rem] text-ink-faint pb-2">
          想让 AI 重新生成完整词条？
          <Link href="/add" className="text-forest hover:text-forest-deep transition-colors ml-1">
            去添加页
          </Link>
        </p>
      </main>
    </div>
  );
}
