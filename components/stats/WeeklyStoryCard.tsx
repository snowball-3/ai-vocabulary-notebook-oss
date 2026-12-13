"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  addLocalDays,
  dateKeyFromIso,
  startOfLocalDay,
  toLocalDateKey,
} from "@/lib/date";
import type { WordEntry } from "@/lib/types";
import { formatMeaningCn } from "@/lib/meaning";
import {
  readWeeklyStoryCache,
  weeklyStorySignature,
  writeWeeklyStoryCache,
  type WeeklyStoryCache,
} from "@/lib/weekly-story-cache";
import { useIsOnline } from "@/lib/use-online";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";

/** 一次最多交给 AI 的词数（与接口上限一致） */
const MAX_STORY_WORDS = 20;
/** 本周新词不足这个数时，用最近 7 天复习过的词补齐 */
const MIN_STORY_WORDS = 5;
/** 少于 3 个词不发起请求（接口下限，写不出有意义的集合） */
const API_MIN_WORDS = 3;
/** 客户端超时略大于服务端 30s，避免服务端还在重试时客户端先断开 */
const CLIENT_TIMEOUT_MS = 35_000;

const ERROR_MESSAGES: Record<string, string> = {
  MISSING_API_KEY:
    "服务端未配置 AI Key：请在 .env.local 设置 DEEPSEEK_API_KEY，然后重启服务再试。",
  DEEPSEEK_TIMEOUT: "AI 生成超时（30 秒），请稍后重试。",
  DEEPSEEK_ERROR: "AI 服务暂时不可用，请稍后重试。",
  JSON_PARSE_ERROR: "AI 返回内容无法解析，请重试。",
  SCHEMA_VALIDATION_ERROR: "AI 返回内容不符合要求，请重试。",
  INVALID_INPUT: "提交的词条数据不合法，请刷新页面后重试。",
  NETWORK_ERROR: "网络连接失败，请检查网络后重试。",
  CLIENT_TIMEOUT: "生成超时，请稍后重试。",
};

const FALLBACK_ERROR_MESSAGE = "生成失败，请稍后重试。";

interface StoryTarget {
  selected: WordEntry[];
  weekLabel: string;
  signature: string;
  weekNewCount: number;
  supplementedCount: number;
}

/** 取本周（周一起）新增词；不足 5 个时补最近 7 天复习过的词；最多 20 个 */
function buildStoryTarget(words: WordEntry[], now: Date = new Date()): StoryTarget {
  const today = startOfLocalDay(now);
  const weekday = (today.getDay() + 6) % 7; // 周一 = 0
  const monday = addLocalDays(today, -weekday);
  const sunday = addLocalDays(monday, 6);
  const mondayKey = toLocalDateKey(monday);
  const sundayKey = toLocalDateKey(sunday);
  const weekLabel = `${mondayKey} ~ ${sundayKey}`;

  const withMeaning = words.filter(
    (word) =>
      typeof word.meaningCn === "string" && word.meaningCn.trim().length > 0
  );

  const selected: WordEntry[] = [];
  const seen = new Set<string>();
  function push(word: WordEntry): boolean {
    if (selected.length >= MAX_STORY_WORDS) return false;
    const key = (word.normalizedWord || word.word).trim().toLowerCase();
    if (!key || seen.has(key)) return true;
    seen.add(key);
    selected.push(word);
    return true;
  }

  // 1) 本周（周一起）新增的词，新的排前面
  const weekNew = withMeaning
    .filter((word) => {
      const key = dateKeyFromIso(word.createdAt);
      return key.length > 0 && key >= mondayKey && key <= sundayKey;
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  for (const word of weekNew) {
    if (!push(word)) break;
  }
  const weekNewCount = selected.length;

  // 2) 不足 5 个：补最近 7 天复习过的词（最多补到 5 个）
  if (selected.length < MIN_STORY_WORDS) {
    const todayKey = toLocalDateKey(today);
    const recentStartKey = toLocalDateKey(addLocalDays(today, -6));
    const recentlyReviewed = withMeaning
      .filter((word) => {
        const key = dateKeyFromIso(word.lastReviewedAt);
        return key.length > 0 && key >= recentStartKey && key <= todayKey;
      })
      .sort((a, b) =>
        (a.lastReviewedAt ?? "") < (b.lastReviewedAt ?? "") ? 1 : -1
      );
    for (const word of recentlyReviewed) {
      if (selected.length >= MIN_STORY_WORDS) break;
      if (!push(word)) break;
    }
  }

  const finalWords = selected.slice(0, MAX_STORY_WORDS);
  return {
    selected: finalWords,
    weekLabel,
    signature: weeklyStorySignature(finalWords),
    weekNewCount,
    supplementedCount: Math.max(0, finalWords.length - weekNewCount),
  };
}

interface WeeklyStoryResponse {
  story: string;
  translation: string;
  wordsUsed: string[];
  model: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStoryResponse(payload: unknown): WeeklyStoryResponse | null {
  if (!isRecord(payload)) return null;
  const story = typeof payload.story === "string" ? payload.story.trim() : "";
  const translation =
    typeof payload.translation === "string" ? payload.translation.trim() : "";
  const wordsUsed = Array.isArray(payload.wordsUsed)
    ? payload.wordsUsed
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];
  const model = typeof payload.model === "string" ? payload.model : "";
  if (!story || !translation) return null;
  return { story, translation, wordsUsed, model };
}

function resolveErrorMessage(code: string, serverMessage: unknown): string {
  const mapped = ERROR_MESSAGES[code];
  if (mapped) return mapped;
  if (typeof serverMessage === "string" && serverMessage.trim()) {
    return serverMessage.trim();
  }
  return FALLBACK_ERROR_MESSAGE;
}

function formatGeneratedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface WeeklyStoryCardProps {
  /** 统计页已读出的词条，直接传入避免重复读 IndexedDB */
  words: WordEntry[];
}

/** 本周词故事：手动生成、按「周 + 词签名」缓存，可重新生成 */
export function WeeklyStoryCard({ words }: WeeklyStoryCardProps) {
  const isOffline = !useIsOnline();
  const target = useMemo(() => buildStoryTarget(words), [words]);

  // 读取缓存放在 useMemo（渲染期读取 localStorage，SSR 下自然为 null），
  // 这样"缓存命中"不需要 effect + setState，也不违反 react-hooks/set-state-in-effect
  const cached = useMemo(() => {
    const cache = readWeeklyStoryCache(target.signature);
    if (!cache || cache.weekLabel !== target.weekLabel) return null;
    return cache;
  }, [target.signature, target.weekLabel]);

  const [generated, setGenerated] = useState<WeeklyStoryCache | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(
    null
  );

  const story =
    generated &&
    generated.signature === target.signature &&
    generated.weekLabel === target.weekLabel
      ? generated
      : cached;

  const tooFewWords = target.selected.length < API_MIN_WORDS;

  async function handleGenerate(options?: { regenerate?: boolean }): Promise<void> {
    const regenerate = options?.regenerate === true;
    if (tooFewWords) {
      showToast(
        `可用词条不足 ${API_MIN_WORDS} 个，先去收词或复习几天再来吧`,
        "info"
      );
      return;
    }
    if (regenerate) {
      const confirmed = window.confirm(
        "重新生成会覆盖当前故事，并消耗一次 AI 调用，确定继续？"
      );
      if (!confirmed) return;
    }

    setLoading(true);
    setError(null);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
    try {
      const response = await fetch("/api/weekly-story", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          words: target.selected.map((word) => ({
            word: word.word,
            meaningCn: word.meaningCn,
          })),
          weekLabel: target.weekLabel,
        }),
        signal: controller.signal,
      });

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const errorRecord = isRecord(payload) && isRecord(payload.error)
          ? payload.error
          : null;
        const code =
          errorRecord && typeof errorRecord.code === "string"
            ? errorRecord.code
            : "DEEPSEEK_ERROR";
        const serverMessage =
          errorRecord && typeof errorRecord.message === "string"
            ? errorRecord.message
            : undefined;
        setError({
          code,
          message: resolveErrorMessage(code, serverMessage),
        });
        return;
      }

      const parsed = parseStoryResponse(payload);
      if (!parsed) {
        setError({
          code: "SCHEMA_VALIDATION_ERROR",
          message: ERROR_MESSAGES.SCHEMA_VALIDATION_ERROR,
        });
        return;
      }

      const cache: WeeklyStoryCache = {
        weekLabel: target.weekLabel,
        signature: target.signature,
        story: parsed.story,
        translation: parsed.translation,
        wordsUsed: parsed.wordsUsed,
        generatedAt: new Date().toISOString(),
      };
      writeWeeklyStoryCache(cache);
      setGenerated(cache);
      showToast("本周故事已生成", "success");
    } catch (fetchError: unknown) {
      const aborted =
        typeof fetchError === "object" &&
        fetchError !== null &&
        (fetchError as { name?: unknown }).name === "AbortError";
      setError({
        code: aborted ? "CLIENT_TIMEOUT" : "NETWORK_ERROR",
        message: aborted
          ? ERROR_MESSAGES.CLIENT_TIMEOUT
          : ERROR_MESSAGES.NETWORK_ERROR,
      });
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  }

  const usedWords =
    story && story.wordsUsed.length > 0
      ? story.wordsUsed
      : story
        ? target.selected.map((word) => word.word)
        : [];

  return (
    <div className="space-y-3">
      <p className="text-[0.75rem] leading-relaxed text-ink-faint">
        本周新增 {target.weekNewCount} 个词
        {target.supplementedCount > 0
          ? `，补 ${target.supplementedCount} 个最近复习词`
          : ""}
        {target.selected.length > 0
          ? ` · 本次使用 ${target.selected.length} 个有释义的词`
          : ""}
        。一次最多 20 个词，每周手动生成一次即可。
      </p>

      {tooFewWords ? (
        <p className="text-sm leading-relaxed text-ink-soft">
          可用词条不足 {API_MIN_WORDS} 个（需要带中文释义）：先去
          <Link href="/capture" className="mx-0.5 text-forest hover:underline">
            收词
          </Link>
          ，或复习几天后再来生成。
        </p>
      ) : (
        <>
          {!story && (
            <div className="flex flex-wrap gap-1.5">
              {target.selected.map((word) => (
                <span
                  key={word.id}
                  title={formatMeaningCn(word.meaningCn)}
                  className="max-w-[9rem] truncate rounded-full bg-forest-soft px-2 py-0.5 text-[0.75rem] text-forest"
                >
                  {word.word}
                </span>
              ))}
            </div>
          )}

          {error && (
            <div className="space-y-1.5 rounded-lg border border-clay/30 bg-clay-soft p-3 text-xs text-clay">
              <p className="break-words leading-relaxed">{error.message}</p>
              <button
                type="button"
                onClick={() => {
                  void handleGenerate();
                }}
                disabled={loading}
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2 disabled:opacity-50"
              >
                <Icon name="refresh" size={13} />
                重试
              </button>
            </div>
          )}

          {story ? (
            <div className="space-y-2.5">
              <p className="whitespace-pre-line break-words font-display text-[1rem] leading-relaxed text-ink">
                {story.story}
              </p>

              <details className="rounded-lg bg-paper-deep/40 px-3 py-2">
                <summary className="cursor-pointer select-none text-xs font-medium text-ink-soft">
                  中文大意
                </summary>
                <p className="mt-1.5 break-words text-xs leading-relaxed text-ink-soft">
                  {story.translation}
                </p>
              </details>

              {usedWords.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[0.75rem] text-ink-faint">用到的词</p>
                  <div className="flex flex-wrap gap-1.5">
                    {usedWords.map((word) => (
                      <span
                        key={word}
                        className="rounded-full bg-forest-soft px-2 py-0.5 text-[0.75rem] text-forest"
                      >
                        {word}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[0.75rem] tabular-nums text-ink-faint">
                  {isOffline ? "当前离线 · " : ""}
                  生成于 {formatGeneratedAt(story.generatedAt)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void handleGenerate({ regenerate: true });
                  }}
                  disabled={loading || isOffline}
                  className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
                >
                  <Icon name="refresh" size={13} />
                  {loading ? "生成中…" : "重新生成"}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  void handleGenerate();
                }}
                disabled={loading || isOffline}
                className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
              >
                <Icon name="spark" size={15} />
                {loading ? "生成中…" : "生成本周故事"}
              </button>
              {isOffline && (
                <p className="text-[0.75rem] text-amber">当前离线，联网后再生成。</p>
              )}
              {loading && (
                <p className="text-[0.75rem] text-ink-faint">AI 正在用本周的词写故事…</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
