"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { ReviewEvent, WordEntry } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { getStreak } from "@/lib/streak";
import { toLocalDateKey } from "@/lib/date";
import {
  alphabetCoverage,
  buildHeatmap,
  buildOverview,
  computeBadges,
  groupWordsByDay,
  pickRevisitWord,
  sourceDistribution,
  stageDistribution,
  tagDistribution,
} from "@/lib/stats";
import { LoadingState } from "@/components/LoadingState";
import { EmptyState } from "@/components/EmptyState";
import { ErrorMessage } from "@/components/ErrorMessage";
import { StatsSection } from "@/components/stats/StatsSection";
import { OverviewGrid } from "@/components/stats/OverviewGrid";
import { TodayBar } from "@/components/stats/TodayBar";
import { TrendBars } from "@/components/stats/TrendBars";
import { RevisitCard } from "@/components/stats/RevisitCard";
import { MonthCalendar } from "@/components/stats/MonthCalendar";
import { ActivityHeatmap } from "@/components/stats/ActivityHeatmap";
import { DistributionSection } from "@/components/stats/DistributionSection";
import { AlphabetGrid } from "@/components/stats/AlphabetGrid";
import { BadgeWall } from "@/components/stats/BadgeWall";
import { WeeklyStoryCard } from "@/components/stats/WeeklyStoryCard";
import { WordCloud } from "@/components/stats/WordCloud";
import { TtsPlayer } from "@/components/tts/TtsPlayer";
import { isOverdue } from "@/lib/utils";
import { Icon } from "@/components/ui/Icon";
import { useSyncApplied } from "@/lib/sync/use-sync";
import { BackButton } from "@/components/ui/BackButton";

interface StatsSnapshot {
  words: WordEntry[];
  events: ReviewEvent[];
  streak: ReturnType<typeof getStreak>;
}

/** 「再抽一个」：本地随机，不改每日种子 */
function pickRandomWord(words: WordEntry[], excludeId?: string): WordEntry | null {
  const pool = words.filter((word) => word.meaningCn && word.id !== excludeId);
  const source = pool.length > 0 ? pool : words.filter((word) => word.meaningCn);
  if (source.length === 0) return null;
  return source[Math.floor(Math.random() * source.length)];
}

export default function StatsPage() {
  const [snapshot, setSnapshot] = useState<StatsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [revisitOverride, setRevisitOverride] = useState<WordEntry | null>(null);
  // 后台同步拉到新数据时自增：重新读取快照，统计页自动刷新
  const syncApplied = useSyncApplied();

  // 只读一次：词条 + 复习事件（聚合全部走 useMemo）
  useEffect(() => {
    void (async () => {
      try {
        const [words, events] = await Promise.all([
          storage.getAllWords(),
          storage.getReviewEvents(),
        ]);
        setSnapshot({ words, events, streak: getStreak() });
        setError(null);
      } catch {
        setError("统计数据读取失败，请重试");
      } finally {
        setLoading(false);
      }
    })();
  }, [reloadToken, syncApplied]);

  function handleRetry() {
    setLoading(true);
    setError(null);
    setRevisitOverride(null);
    setReloadToken((token) => token + 1);
  }

  const words = useMemo(() => snapshot?.words ?? [], [snapshot]);
  const events = useMemo(() => snapshot?.events ?? [], [snapshot]);
  const todayKey = useMemo(() => toLocalDateKey(), []);
  const dueWords = useMemo(() => words.filter((word) => isOverdue(word.nextReviewAt)), [words]);

  const overview = useMemo(
    () => (snapshot ? buildOverview(snapshot.words, snapshot.events, snapshot.streak) : null),
    [snapshot]
  );
  const wordsByDay = useMemo(() => groupWordsByDay(words), [words]);
  const newWordsToday = wordsByDay.get(todayKey)?.length ?? 0;

  const heatmap = useMemo(() => buildHeatmap(events, words, 12), [events, words]);
  const heatmapTotals = useMemo(
    () =>
      heatmap.reduce(
        (totals, day) => ({
          reviews: totals.reviews + day.reviews,
          newWords: totals.newWords + day.newWords,
        }),
        { reviews: 0, newWords: 0 }
      ),
    [heatmap]
  );

  // 近 14 天趋势：直接复用上面的 12 周窗口最后 14 条，不新增聚合口径
  const trend = useMemo(() => heatmap.slice(-14), [heatmap]);

  const revisitBase = useMemo(() => (snapshot ? pickRevisitWord(snapshot.words) : null), [snapshot]);
  const revisitWord = revisitOverride ?? revisitBase;

  const stageDist = useMemo(() => stageDistribution(words), [words]);
  const tagDist = useMemo(() => tagDistribution(words), [words]);
  const sourceDist = useMemo(() => sourceDistribution(words), [words]);
  const alphabet = useMemo(() => alphabetCoverage(words), [words]);
  const badges = useMemo(() => (overview ? computeBadges(overview) : []), [overview]);

  const accuracyText =
    overview && overview.accuracy30d !== null
      ? ` · 近 30 天准确率 ${Math.round(overview.accuracy30d * 100)}%`
      : "";
  const heatmapSubtitle = `近 12 周：复习 ${heatmapTotals.reviews} 次 · 新增 ${heatmapTotals.newWords} 词${accuracyText}`;
  const isEmpty = !loading && !error && words.length === 0;
  const hasNoEvents = !loading && !error && events.length === 0 && words.length > 0;

  function handleNextRevisit() {
    setRevisitOverride(pickRandomWord(words, revisitWord?.id));
  }

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="btn-ghost flex-shrink-0 px-1.5 text-ink-soft" iconSize={20} />
          <div className="min-w-0 flex-1">
            <p className="section-title">Statistics</p>
            <h1 className="font-display text-lg font-semibold leading-tight text-ink">统计</h1>
          </div>
          {!loading && !error && words.length > 0 && (
            <span className="flex-shrink-0 text-xs tabular-nums text-ink-faint">
              {words.length} 词
            </span>
          )}
        </div>
      </header>

      <main className="flex-1 px-4 py-4 space-y-4">
        {error ? (
          <ErrorMessage message={error} onRetry={handleRetry} />
        ) : loading ? (
          <LoadingState message="正在汇总统计..." />
        ) : isEmpty ? (
          <EmptyState
            title="还没有可统计的数据"
            description="先收几个词、复习几次，这里会逐步出现词历、热力图、分布、徽章和温故卡。"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link href="/capture" className="btn-primary">
                  去收词
                  <Icon name="arrow-right" size={15} />
                </Link>
                <Link href="/add" className="btn-secondary">
                  添加单词
                </Link>
              </div>
            }
          />
        ) : (
          <div className="animate-fade-in space-y-4">
            {hasNoEvents && (
              <div className="flex items-start gap-2 rounded-paper border border-amber/30 bg-amber-soft/60 p-3 text-[0.8125rem] leading-relaxed text-ink-soft">
                <span className="mt-0.5 flex-shrink-0 text-amber">
                  <Icon name="spark" size={15} />
                </span>
                <p>
                  复习明细从本版本开始记录：此前没有复习事件，复习次数 / 热力图 / 准确率会从今天起累积。
                </p>
              </div>
            )}

            {overview && <OverviewGrid overview={overview} />}

            {overview && (
              <TodayBar
                todayKey={todayKey}
                reviewsToday={overview.reviewedToday}
                newWordsToday={newWordsToday}
                streakCurrent={overview.streakCurrent}
              />
            )}

            <StatsSection
              title="今日词表 · 连播"
              subtitle="把今天到期的词串成播放列表，英文每词读两遍（通勤/睡前听词）"
            >
              <TtsPlayer words={dueWords} title="今日待复习" />
            </StatsSection>

            <StatsSection title="趋势" subtitle="近 14 天：复习（森林绿）与新增词条（墨色）">
              <TrendBars days={trend} />
            </StatsSection>

            <StatsSection title="温故" subtitle="每天固定一个旧词，帮你把学过的词捡回来">
              <RevisitCard word={revisitWord} onNext={handleNextRevisit} />
            </StatsSection>

            <StatsSection title="词历" subtitle="色块按当天新增词数分 4 档，点击某天查看新增词条">
              <MonthCalendar words={words} />
            </StatsSection>

            <StatsSection title="活动热力图" subtitle={heatmapSubtitle}>
              <ActivityHeatmap days={heatmap} />
            </StatsSection>

            <StatsSection title="分布" subtitle="复习阶段 / 标签 Top8 / 来源">
              <DistributionSection stage={stageDist} tags={tagDist} sources={sourceDist} />
            </StatsSection>

            <StatsSection
              title="词云"
              subtitle="字号按 ECDICT 词频、颜色按复习阶段；点击任意词进详情"
            >
              <WordCloud words={words} />
            </StatsSection>

            <StatsSection title="A–Z 图鉴" subtitle="按首字母看收录覆盖，空格显示「—」">
              <AlphabetGrid coverage={alphabet} />
            </StatsSection>

            <StatsSection
              title="本周词故事"
              subtitle="用本周新词生成一段英文小故事（AI 手动生成，按周缓存）"
            >
              <WeeklyStoryCard words={words} />
            </StatsSection>

            <StatsSection title="徽章墙" subtitle="收录、掌握、复习、坚持四组里程碑">
              <BadgeWall badges={badges} />
            </StatsSection>

            <p className="pb-2 text-center text-[0.75rem] leading-relaxed text-ink-faint">
              统计只基于本机数据（IndexedDB），不上传服务器。
              <br />
              词条总数 {overview?.totalWords ?? 0} · 已掌握 {overview?.mastered ?? 0} · 连续{" "}
              {overview?.streakCurrent ?? 0} 天
              {" · "}
              <Link href="/capture" className="text-forest hover:underline">
                继续收词
              </Link>
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
