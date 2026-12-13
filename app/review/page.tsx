"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { WordEntry, ReviewResult, SchedulerMode } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { ReviewCard } from "@/components/ReviewCard";
import { LoadingState } from "@/components/LoadingState";
import { EmptyState } from "@/components/EmptyState";
import { recordReview } from "@/lib/streak";
import { startOfLocalDay } from "@/lib/date";
import { getSchedulerMode, previewReview } from "@/lib/scheduler";
import { Icon } from "@/components/ui/Icon";
import { BackButton } from "@/components/ui/BackButton";
import { TtsPlayer } from "@/components/tts/TtsPlayer";
import { useSyncApplied } from "@/lib/sync/use-sync";
import { showToast } from "@/components/Toast";

export default function ReviewPage() {
  const [words, setWords] = useState<WordEntry[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [done, setDone] = useState(false);
  // 今天已复习次数（null = 未取到，失败时直接不展示，不阻塞完成页）
  const [todayReviewCount, setTodayReviewCount] = useState<number | null>(null);
  // 当前调度算法（ls 读取，挂载后才取值，避免 SSR/hydration 不一致）
  const [schedulerMode, setSchedulerMode] = useState<SchedulerMode | null>(null);
  // 已开始答题后不再因后台同步刷新词表（避免打断当前卡片）
  const startedRef = useRef(false);
  const syncApplied = useSyncApplied();

  useEffect(() => {
    void (async () => {
      // 首次加载 + 后台同步拉到新词时刷新；已开始答题则不动当前列表
      if (!startedRef.current) {
        try {
          const due = await storage.getDueWords();
          setWords(due);
        } catch {
          setWords([]);
        }
      }
      try {
        setSchedulerMode(getSchedulerMode());
      } catch {
        setSchedulerMode(null);
      }
      setLoading(false);
    })();
  }, [syncApplied]);

  const currentWord = index < words.length ? words[index] : undefined;

  /** 当前词的三档「下次复习间隔」预览（按当前算法实时算，不写库） */
  const previews = useMemo(() => {
    if (!currentWord) return null;
    try {
      return previewReview(currentWord);
    } catch (error) {
      // 预览失败不应阻塞答题；记录到控制台方便排查具体词条
      console.warn("[review] 下次间隔预览失败", currentWord.word, error);
      return null;
    }
  }, [currentWord]);

  /** 统计"今天已复习次数"：本地今日 0 点 → 现在的事件条数（次数，不是词数） */
  async function loadTodayReviewCount() {
    try {
      const since = startOfLocalDay().toISOString();
      const events = await storage.getReviewEventsSince(since);
      setTodayReviewCount(events.length);
    } catch {
      // 统计失败不影响复习完成页
      setTodayReviewCount(null);
    }
  }

  async function handleResult(result: ReviewResult) {
    startedRef.current = true;
    const word = words[index];
    try {
      await storage.updateReview(word.id, result);
      recordReview(); // Track streak

      if (index + 1 >= words.length) {
        setDone(true);
        // 不阻塞完成页：先展示完成态，再异步取今日复习次数
        void loadTodayReviewCount();
      } else {
        setIndex((i) => i + 1);
      }
    } catch (error) {
      // 不要静默失败：否则按钮会一直禁用、用户以为卡死
      const detail =
        error instanceof Error && error.message
          ? `：${error.message}`
          : "";
      console.error("[review] 保存复习结果失败", word.word, error);
      showToast(`复习结果保存失败，请重试${detail}`, "error");
      throw error;
    }
  }

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="btn-ghost flex-shrink-0 px-1.5 text-ink-soft" iconSize={20} />
          <div className="min-w-0 flex-1">
            <p className="section-title">Recite</p>
            <h1 className="font-display text-lg font-semibold leading-tight text-ink">
              今日复习
            </h1>
          </div>
          {schedulerMode && (
            <span
              className="flex-shrink-0 rounded-full border border-forest/25 bg-forest-soft px-2 py-0.5 text-[0.75rem] font-medium text-forest"
              title="当前复习调度算法（可在设置页切换）"
            >
              {schedulerMode === "fsrs" ? "FSRS" : "阶梯"}
            </span>
          )}
        </div>
      </header>

      <main className="flex-1 px-4 py-4">
        {loading ? (
          <LoadingState />
        ) : words.length === 0 ? (
          <EmptyState
            icon="check"
            title="今日无需复习"
            description="你的词库暂时没有到期的单词，继续保持！"
            action={
              <Link href="/" className="btn-secondary">
                返回首页
              </Link>
            }
          />
        ) : done ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full border border-forest/30 bg-forest-soft text-forest shadow-paper">
              <Icon name="check" size={24} />
            </div>
            <h2 className="mb-2 font-display text-2xl font-semibold text-ink">
              今日复习完成
            </h2>
            <div className="mb-6 space-y-1">
              <p className="text-sm text-ink-soft">
                共复习了{" "}
                <span className="font-display font-semibold text-ink tabular-nums">
                  {words.length}
                </span>{" "}
                个单词
              </p>
              {todayReviewCount !== null && (
                <p className="text-[0.75rem] text-ink-faint">
                  今天已复习{" "}
                  <span className="font-semibold text-forest tabular-nums">
                    {todayReviewCount}
                  </span>{" "}
                  次（按复习次数统计，不是单词数）
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Link href="/stats" className="btn-secondary">
                查看统计
                <Icon name="chart" size={15} />
              </Link>
              <Link href="/quiz" className="btn-secondary">
                去猜词
                <Icon name="quiz" size={15} />
              </Link>
              <Link href="/" className="btn-primary">
                <Icon name="arrow-left" size={15} />
                返回首页
              </Link>
            </div>

            <div className="mt-7 w-full max-w-md">
              <TtsPlayer words={words} title="今天复习的词" />
            </div>
          </div>
        ) : (
          <ReviewCard
            key={words[index].id}
            word={words[index]}
            index={index}
            total={words.length}
            preview={previews}
            onResult={handleResult}
          />
        )}
      </main>
    </div>
  );
}
