"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import Link from "next/link";
import type { WordEntry } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { WordCard } from "@/components/WordCard";
import { EmptyState } from "@/components/EmptyState";
import { LoadingState } from "@/components/LoadingState";
import { Icon } from "@/components/ui/Icon";
import { isOverdue } from "@/lib/utils";
import { getStreak } from "@/lib/streak";
import { countPendingCaptures } from "@/lib/capture";
import { buildOverview } from "@/lib/stats";
import { useSyncApplied } from "@/lib/sync/use-sync";

/** 首页「统计」入口卡需要的最小概览数据 */
type HomeStats = {
  totalWords: number;
  mastered: number;
  streakCurrent: number;
};

/** 首页列表每页条数（未到期词条 / 筛选结果分页） */
const PAGE_SIZE = 20;

/** 非筛选视图里待复习卡片最多展示 20 张，其余引导去 /review */
const DUE_PREVIEW_LIMIT = 20;

/** 考试标签筛选（key 与 word.lexical.tags 对齐，文案与词条详情一致） */
const EXAM_TAG_OPTIONS: { key: string; label: string }[] = [
  { key: "zk", label: "中考" },
  { key: "gk", label: "高考" },
  { key: "cet4", label: "四级" },
  { key: "cet6", label: "六级" },
  { key: "ky", label: "考研" },
  { key: "ielts", label: "雅思" },
  { key: "toefl", label: "托福" },
  { key: "gre", label: "GRE" },
];

/** 本地库读取超时：IndexedDB 被其他标签页占用/浏览器禁用时会一直 pending，页面不能无限转圈 */
const LOAD_TIMEOUT_MS = 8_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒）`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/** 把底层异常翻译成用户能照做的提示（不吞掉原始信息，方便排查） */
function describeLoadError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/超时/.test(raw)) {
    return `${raw}：可能是另一个标签页占用了本地数据库，或浏览器禁用了 IndexedDB。关闭其它标签页后重试。`;
  }
  if (/indexeddb|idb|blocked|denied|not allowed|security/i.test(raw)) {
    return `${raw}：浏览器不允许访问本地数据库。请退出无痕/隐私模式，或允许本站存储后重试。`;
  }
  return `读取本地数据失败：${raw}`;
}

export default function HomePage() {
  const [words, setWords] = useState<WordEntry[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  /** 首页读取失败/超时的原因：非空时展示错误卡片（不再无限「加载中」） */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeExamTag, setActiveExamTag] = useState<string | null>(null);
  const [todayReviewed, setTodayReviewed] = useState(0);
  const [pendingCaptureCount, setPendingCaptureCount] = useState(0);
  // 统计卡数据：取数失败时为 null（隐藏卡片，不影响首页其他功能）
  const [statsSummary, setStatsSummary] = useState<HomeStats | null>(null);
  // 列表分页：默认显示 20 条，切标签/改搜索词时重置
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const loadWords = useCallback(async () => {
    // 词条与复习事件一起取；事件取不到只隐藏统计卡
    const [all, events] = await Promise.all([
      withTimeout(storage.getAllWords(), LOAD_TIMEOUT_MS, "读取词库"),
      storage.getReviewEvents().catch(() => null),
    ]);
    all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    setWords(all);
    setAllTags(await storage.getAllTags());
    setTodayReviewed(await storage.getTodayReviewedCount());
    try {
      setPendingCaptureCount(await countPendingCaptures());
    } catch {
      // 收词箱不可用时只是不显示角标，不影响首页
      setPendingCaptureCount(0);
    }
    if (events) {
      try {
        const overview = buildOverview(all, events, getStreak());
        setStatsSummary({
          totalWords: overview.totalWords,
          mastered: overview.mastered,
          streakCurrent: overview.streakCurrent,
        });
      } catch {
        setStatsSummary(null);
      }
    } else {
      setStatsSummary(null);
    }
  }, []);

  /**
   * 首页数据加载的兜底包装：
   * 之前没有 try/catch —— IndexedDB 打开失败（无痕模式/被其他标签页占用）时
   * Promise 永远不 settle，loading 一直是 true，页面就卡在「加载中」。
   */
  const load = useCallback(async () => {
    try {
      await loadWords();
      setLoadError(null);
    } catch (error) {
      setLoadError(describeLoadError(error));
    } finally {
      setLoading(false);
    }
  }, [loadWords]);

  // 后台同步拉到新数据时 syncApplied 自增：用作加载 effect 的依赖，自动刷新列表
  const syncApplied = useSyncApplied();

  useEffect(() => {
    // storage 读取是异步的；放到 effect 内的立即执行函数里，避免同步 setState
    void (async () => {
      await load();
    })();
  }, [load, syncApplied]);

  const { total, due, mastered, wrongCount } = useMemo(() => ({
    total: words.length,
    due: words.filter((w) => isOverdue(w.nextReviewAt)).length,
    mastered: words.filter((w) => w.reviewStage >= 7).length,
    wrongCount: words.filter((w) => w.wrongCount > 0).length,
  }), [words]);

  const streak = useMemo(() => getStreak(), []);

  // 「已掌握」统一用统计口径（buildOverview 按自定义复习间隔算）：
  // 统计卡可用时以 overview 为准；事件取数失败时回退到旧的 reviewStage>=7 近似值。
  const masteredDisplay = statsSummary?.mastered ?? mastered;

  const displayed = useMemo(() => {
    let filtered = words;
    if (activeTag) {
      filtered = filtered.filter((w) => (w.tags ?? []).includes(activeTag));
    }
    if (activeExamTag) {
      filtered = filtered.filter((w) => {
        const tags = Array.isArray(w.lexical?.tags) ? w.lexical.tags : [];
        return tags.some(
          (tag) => typeof tag === "string" && tag.trim().toLowerCase() === activeExamTag
        );
      });
    }
    if (query.trim()) {
      filtered = filtered.filter(
        (w) =>
          w.word.toLowerCase().includes(query.toLowerCase()) ||
          w.normalizedWord.includes(query.toLowerCase()) ||
          w.meaningCn.includes(query) ||
          (w.meaningEn?.toLowerCase().includes(query.toLowerCase()) ?? false)
      );
    }
    return filtered;
  }, [words, query, activeTag, activeExamTag]);

  // 考试标签数量：只显示实际有词的考试（中考/高考/四六级/考研/雅思/托福/GRE）
  const examOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const word of words) {
      const tags = Array.isArray(word.lexical?.tags) ? word.lexical.tags : [];
      for (const raw of tags) {
        const key = typeof raw === "string" ? raw.trim().toLowerCase() : "";
        if (!key) continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return EXAM_TAG_OPTIONS.map((option) => ({
      ...option,
      count: counts.get(option.key) ?? 0,
    })).filter((option) => option.count > 0);
  }, [words]);

  // 待复习区（!query 时置顶、最多预览 20 张）与其余词条（分页）
  const { dueWords, restWords } = useMemo(() => {
    const dueList: WordEntry[] = [];
    const restList: WordEntry[] = [];
    for (const word of displayed) {
      if (isOverdue(word.nextReviewAt)) dueList.push(word);
      else restList.push(word);
    }
    return { dueWords: dueList, restWords: restList };
  }, [displayed]);

  // 搜索时：全部匹配结果按 20/页；否则：待复习最多 20 张 + 其余最近 20 条
  const hasQuery = query.trim().length > 0;
  const isFiltered = hasQuery || activeTag !== null || activeExamTag !== null;
  // 筛选视图保持「待复习置顶」的顺序，但整体按 20/页分页
  const orderedDisplayed = useMemo(() => [...dueWords, ...restWords], [dueWords, restWords]);
  const visibleOrdered = orderedDisplayed.slice(0, visibleCount);
  const visibleDue = isFiltered ? dueWords : dueWords.slice(0, DUE_PREVIEW_LIMIT);
  const dueHidden = isFiltered ? 0 : Math.max(0, dueWords.length - visibleDue.length);
  const visibleRest = restWords.slice(0, visibleCount);
  const shownCount = isFiltered
    ? visibleOrdered.length
    : visibleDue.length + visibleRest.length;
  const hasMore = isFiltered
    ? orderedDisplayed.length > visibleOrdered.length
    : restWords.length > visibleRest.length;

  function handleTagClick(tag: string | null) {
    setActiveTag(tag);
    setVisibleCount(PAGE_SIZE);
  }

  function handleExamTagClick(tag: string | null) {
    setActiveExamTag(tag);
    setVisibleCount(PAGE_SIZE);
  }

  function handleQueryChange(value: string) {
    setQuery(value);
    setVisibleCount(PAGE_SIZE);
  }

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      {/* ── Header ── */}
      <header className="sticky top-0 z-20 glass">
        <div className="px-5 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-forest-soft text-forest flex items-center justify-center flex-shrink-0">
              <Icon name="book" size={18} />
            </span>
            <div className="min-w-0">
              <h1 className="font-display text-lg leading-tight text-ink truncate">生词本</h1>
              <p className="text-[0.75rem] uppercase tracking-[0.18em] text-ink-faint leading-tight">
                Ink &amp; Paper
              </p>
            </div>
          </div>
          <div className="flex items-center gap-0.5 flex-shrink-0">
            {total > 0 && (
              <Link href="/wrong-words" className="btn-ghost gap-1" title="错题本" aria-label="错题本">
                <Icon name="target" size={17} />
                {wrongCount > 0 && <span className="badge-danger tabular-nums">{wrongCount}</span>}
              </Link>
            )}
            <Link href="/settings" className="btn-ghost" title="设置" aria-label="设置">
              <Icon name="settings" size={17} />
            </Link>
          </div>
        </div>
      </header>

      {/* ── Main ── */}
      <main className="flex-1 px-4 py-5 space-y-5">
        {!loading && loadError && (
          <div className="rounded-xl border border-clay/30 bg-clay-soft p-4">
            <p className="text-sm font-medium text-clay">读取本地数据失败</p>
            <p className="mt-1 break-words text-xs leading-relaxed text-clay">{loadError}</p>
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                setLoading(true);
                void load();
              }}
              className="btn-secondary mt-3 px-3 py-1.5 text-xs"
            >
              重试
            </button>
          </div>
        )}
        {loading ? (
          <LoadingState />
        ) : (
          <div className="animate-fade-in space-y-5">
            {/* 页面标题区 */}
            <div className="space-y-1">
              <p className="section-title">
                {total === 0 ? "欢迎来到词汇手册" : "今日词汇手册"}
              </p>
              <p className="font-display text-xl leading-snug text-ink">
                {total === 0
                  ? "收下第一个生词，开始你的词汇手册。"
                  : due > 0
                    ? `今天还有 ${due} 个词在等你复习。`
                    : "今天的复习已经完成，慢慢积累就好。"}
              </p>
            </div>

            {/* 统计条 */}
            {total > 0 && (
              <div className="grid grid-cols-4 gap-2">
                <div className="stat-card">
                  <p className="font-display text-xl leading-none text-ink tabular-nums">{total}</p>
                  <p className="text-[0.75rem] text-ink-faint mt-1.5">词汇量</p>
                </div>
                <div className="stat-card">
                  <p className="font-display text-xl leading-none text-forest tabular-nums">
                    {masteredDisplay}
                  </p>
                  <p className="text-[0.75rem] text-ink-faint mt-1.5">已掌握</p>
                </div>
                <Link href="/review" className="stat-card">
                  <p className="font-display text-xl leading-none text-amber tabular-nums">{due}</p>
                  <p className="text-[0.75rem] text-ink-faint mt-1.5">待复习</p>
                </Link>
                <Link href="/wrong-words" className="stat-card">
                  <p className="font-display text-xl leading-none text-clay tabular-nums">
                    {wrongCount}
                  </p>
                  <p className="text-[0.75rem] text-ink-faint mt-1.5">错题</p>
                </Link>
              </div>
            )}

            {/* 今日任务 / 复习入口 */}
            {total > 0 ? (
              due > 0 ? (
                <Link href="/review" className="hero-card-indigo block">
                  <div className="relative z-10">
                    <div className="flex items-center gap-2">
                      <span className="pulse-dot-red" />
                      <p className="text-[0.75rem] uppercase tracking-[0.16em] text-white/65">今日任务</p>
                    </div>
                    <div className="flex items-baseline gap-2 mt-2">
                      <p className="font-display text-4xl leading-none tabular-nums">{due}</p>
                      <p className="text-white/80 text-base">个单词待复习</p>
                    </div>
                    <p className="mt-2.5 inline-flex items-center gap-1.5 text-sm text-white/70">
                      开始复习 <Icon name="arrow-right" size={15} />
                    </p>
                  </div>
                </Link>
              ) : (
                <div className="hero-card-emerald">
                  <div className="relative z-10">
                    <div className="flex items-center gap-2">
                      <span className="pulse-dot-green" />
                      <p className="text-[0.75rem] uppercase tracking-[0.16em] text-ink-faint">全部完成</p>
                    </div>
                    <p className="font-display text-2xl mt-2">今日无需复习</p>
                    <p className="text-sm text-ink-soft mt-1">保持节奏，明天继续。</p>
                  </div>
                </div>
              )
            ) : (
              <Link href="/add" className="hero-card-violet block">
                <div className="relative z-10 pr-12">
                  <p className="text-[0.75rem] uppercase tracking-[0.16em] text-white/65">第一步</p>
                  <p className="font-display text-2xl mt-1.5">添加第一个单词</p>
                  <p className="text-sm text-white/75 mt-1 inline-flex items-center gap-1.5">
                    让 AI 生成释义、例句和记忆提示 <Icon name="arrow-right" size={14} />
                  </p>
                </div>
              </Link>
            )}

            {/* 快捷入口：收词 / 收词箱 */}
            <div className="grid grid-cols-2 gap-2">
              <Link href="/capture" className="card-interactive p-3 flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-forest-soft text-forest flex items-center justify-center flex-shrink-0">
                  <Icon name="pen" size={16} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink truncate">收词</span>
                  <span className="block text-[0.75rem] text-ink-faint truncate">粘贴即存 · 后台补全</span>
                </span>
              </Link>
              <Link href="/inbox" className="card-interactive p-3 flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-amber-soft text-amber flex items-center justify-center flex-shrink-0">
                  <Icon name="inbox" size={16} />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-ink truncate">收词箱</span>
                    {pendingCaptureCount > 0 && (
                      <span className="badge-warn flex-shrink-0 tabular-nums">{pendingCaptureCount}</span>
                    )}
                  </span>
                  <span className="block text-[0.75rem] text-ink-faint truncate">
                    {pendingCaptureCount > 0 ? `${pendingCaptureCount} 个待补全` : "暂无待补全"}
                  </span>
                </span>
              </Link>
            </div>

            {/* 趣味入口：猜词 + 统计（统计取数失败时猜词占满一行） */}
            <div className="grid grid-cols-2 gap-2">
              <Link
                href="/quiz"
                className={`card-interactive p-3 flex items-center gap-2.5 min-w-0 ${
                  statsSummary ? "" : "col-span-2"
                }`}
              >
                <span className="w-8 h-8 rounded-lg bg-paper-deep text-ink-soft flex items-center justify-center flex-shrink-0">
                  <Icon name="quiz" size={16} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink truncate">猜词</span>
                  <span className="block text-[0.75rem] text-ink-faint truncate">错题 4 选 1</span>
                </span>
              </Link>

              {statsSummary && (
                <Link href="/stats" className="card-interactive p-3 flex flex-col min-w-0">
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-paper-deep text-ink-soft flex items-center justify-center flex-shrink-0">
                      <Icon name="chart" size={16} />
                    </span>
                    <span className="text-sm font-semibold text-ink truncate">统计</span>
                    <Icon name="arrow-right" size={13} className="ml-auto text-ink-faint flex-shrink-0" />
                  </span>
                  <span className="grid grid-cols-3 gap-1 mt-2 text-center">
                    <span className="min-w-0">
                      <span className="block font-display text-sm text-ink tabular-nums leading-none">
                        {statsSummary.totalWords}
                      </span>
                      <span className="block text-[0.75rem] leading-tight text-ink-faint mt-1">总词数</span>
                    </span>
                    <span className="min-w-0">
                      <span className="block font-display text-sm text-forest tabular-nums leading-none">
                        {statsSummary.mastered}
                      </span>
                      <span className="block text-[0.75rem] leading-tight text-ink-faint mt-1">已掌握</span>
                    </span>
                    <span className="min-w-0">
                      <span className="block font-display text-sm text-amber tabular-nums leading-none">
                        {statsSummary.streakCurrent}
                      </span>
                      <span className="block text-[0.75rem] leading-tight text-ink-faint mt-1">连续天数</span>
                    </span>
                  </span>
                </Link>
              )}
            </div>

            {/* 文章阅读入口 */}
            <Link href="/reader" className="card-interactive p-3 flex items-center gap-2.5 min-w-0">
              <span className="w-8 h-8 rounded-lg bg-forest-soft text-forest flex items-center justify-center flex-shrink-0">
                <Icon name="book" size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-ink truncate">文章阅读</span>
                <span className="block text-[0.75rem] text-ink-faint truncate">
                  点词查词、收词、朗读
                </span>
              </span>
              <Icon name="arrow-right" size={14} className="flex-shrink-0 text-ink-faint" />
            </Link>

            {/* 连击卡 */}
            {(streak.currentStreak > 0 || todayReviewed > 0) && (
              <div className="card p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-xl bg-amber-soft text-amber flex items-center justify-center flex-shrink-0">
                    <Icon name="flame" size={18} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink">
                      连续 <span className="font-display text-base">{streak.currentStreak}</span> 天
                    </p>
                    <p className="text-[0.75rem] text-ink-faint">最长 {streak.longestStreak} 天</p>
                  </div>
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="font-display text-xl leading-none text-ink tabular-nums">{todayReviewed}</p>
                  <p className="text-[0.75rem] text-ink-faint mt-1.5">今日已复习</p>
                </div>
              </div>
            )}

            {/* 标签筛选 */}
            {allTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button onClick={() => handleTagClick(null)} className={activeTag === null ? "tag-active" : "tag-default"}>
                  全部
                </button>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    onClick={() => handleTagClick(activeTag === tag ? null : tag)}
                    className={activeTag === tag ? "tag-active" : "tag-default"}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}

            {/* 考试标签筛选（只显示实际有词的考试） */}
            {examOptions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-0.5 text-[0.75rem] text-ink-faint">考试</span>
                {examOptions.map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() =>
                      handleExamTagClick(activeExamTag === option.key ? null : option.key)
                    }
                    aria-pressed={activeExamTag === option.key}
                    className={activeExamTag === option.key ? "tag-active" : "tag-default"}
                  >
                    {option.label}
                    <span className="ml-1 tabular-nums opacity-70">{option.count}</span>
                  </button>
                ))}
              </div>
            )}

            {/* 搜索 */}
            {total > 0 && (
              <div className="relative">
                <Icon
                  name="search"
                  size={16}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-faint pointer-events-none"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => handleQueryChange(e.target.value)}
                  placeholder={`搜索${
                    activeTag
                      ? `「${activeTag}」标签中的`
                      : activeExamTag
                        ? "该考试标签中的"
                        : ""
                  }单词...`}
                  className="input pl-10"
                  suppressHydrationWarning
                />
              </div>
            )}

            {/* 列表：待复习最多预览 20 张，其余/筛选结果分页（20/页） */}
            {total === 0 ? (
              <EmptyState
                title="词库还是空的"
                description="收词或添加单词后，这里会按复习节奏排好你的词汇。"
              />
            ) : activeTag && displayed.length === 0 ? (
              <EmptyState title={`"${activeTag}" 标签中暂无单词`} description="试试其他标签" />
            ) : activeExamTag && displayed.length === 0 ? (
              <EmptyState
                title={`${
                  EXAM_TAG_OPTIONS.find((option) => option.key === activeExamTag)?.label ?? "该考试标签"
                } 暂无单词`}
                description="换个考试标签，或清除筛选试试"
              />
            ) : hasQuery && displayed.length === 0 ? (
              <EmptyState title="没有找到匹配的单词" description={`没有包含"${query}"的词条`} />
            ) : (
              <div className="space-y-5">
                <div className="space-y-2">
                  {isFiltered
                    ? visibleOrdered.map((w) => <WordCard key={w.id} word={w} />)
                    : (
                      <>
                        {visibleDue.map((w) => (
                          <WordCard key={w.id} word={w} />
                        ))}
                        {dueHidden > 0 && (
                          <Link
                            href="/review"
                            className="card-interactive flex items-center justify-between gap-2 px-4 py-3"
                          >
                            <span className="min-w-0 text-sm text-ink-soft">
                              还有{" "}
                              <span className="font-display text-base text-ink tabular-nums">
                                {dueHidden}
                              </span>{" "}
                              个词待复习
                            </span>
                            <span className="inline-flex flex-shrink-0 items-center gap-1 text-xs font-medium text-forest">
                              去复习 <Icon name="arrow-right" size={13} />
                            </span>
                          </Link>
                        )}
                        {visibleRest.map((w) => (
                          <WordCard key={w.id} word={w} />
                        ))}
                      </>
                    )}
                </div>

                <div className="space-y-2">
                  <p className="text-center text-[0.75rem] text-ink-faint tabular-nums">
                    共 {displayed.length} 词 · 已显示 {shownCount}
                  </p>
                  {hasMore && (
                    <button
                      onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                      className="btn-secondary w-full py-2 text-sm"
                    >
                      加载更多（+{PAGE_SIZE}）
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* FAB */}
      <div className="sticky bottom-6 px-4 flex justify-end pointer-events-none z-10">
        <Link
          href="/add"
          aria-label="添加单词"
          className="pointer-events-auto w-14 h-14 bg-forest text-white rounded-2xl shadow-lg flex items-center justify-center hover:bg-forest-deep hover:-translate-y-0.5 active:scale-95 transition-all duration-200"
        >
          <Icon name="plus" size={24} />
        </Link>
      </div>
    </div>
  );
}
