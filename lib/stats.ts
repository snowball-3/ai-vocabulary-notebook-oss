import {
  addLocalDays,
  dateKeyFromIso,
  daysBetweenIso,
  getCalendarGrid,
  recentDateKeys,
  startOfLocalDay,
  toLocalDateKey,
  toLocalMonthKey,
  type CalendarCell,
} from "@/lib/date";
import { getReviewIntervals } from "@/lib/review";
import { getSchedulerMode, isMastered } from "@/lib/scheduler";
import type { ReviewEvent, WordEntry } from "@/lib/types";

/**
 * 统计聚合（纯函数）：只接收已读出的 words / events / streak，
 * 不访问 IndexedDB / localStorage，所有"现在"通过 `now` 参数注入，便于测试与未来复用。
 *
 * 日界口径：全部走 lib/date.ts 的本地日期键（YYYY-MM-DD），禁止 UTC 切片。
 * 旧数据说明：v2 之前没有 review_events，复习类指标从本版本起才准确，不做伪造。
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** 逾期判定：到期时间超过 3 天（与讨论稿口径一致） */
const OVERDUE_DAYS = 3;

/** 温故候选：7 天没见面 */
const REVISIT_IDLE_DAYS = 7;
/** 温故候选：已进入中后段复习阶段 */
const REVISIT_MIN_STAGE = 3;

export interface StatsOverview {
  totalWords: number;
  newThisWeek: number;
  newThisMonth: number;
  mastered: number;
  due: number;
  overdue: number;
  reviewedToday: number;
  reviewCount7d: number;
  reviewCount30d: number;
  accuracy30d: number | null;
  dueForecast7d: number;
  streakCurrent: number;
  streakLongest: number;
}

/** 热力图 / 趋势图的一天 */
export interface DayActivity {
  dateKey: string;
  reviews: number;
  newWords: number;
  /** 0 无活动，1-4 四档强度 */
  level: 0 | 1 | 2 | 3 | 4;
}

export interface DistributionItem {
  key: string;
  label: string;
  count: number;
}

export interface Badge {
  id: string;
  title: string;
  description: string;
  progress: number;
  target: number;
  unlocked: boolean;
}

/** 只依赖 streak 的展示字段，兼容 StreakData / BackupStreak */
export interface StreakLike {
  currentStreak: number;
  longestStreak: number;
}

/** 复习阶段总数 = 自定义间隔数量（不硬编码 7） */
function stageCount(): number {
  return Math.max(1, getReviewIntervals().length);
}

/** 最后一个阶段的下标（达到即视为"已掌握"） */
export function getMasteredStage(): number {
  return stageCount() - 1;
}

function safeTime(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return new Date(iso).getTime();
}

function countByDateKey(events: ReviewEvent[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const event of events) {
    const key = dateKeyFromIso(event.reviewedAt);
    if (!key) continue;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
}

/** 把"活动量"映射到 0-4 档（相对窗口内最大值分档，0 保持 0） */
function withLevels(
  days: Array<{ dateKey: string; reviews: number; newWords: number }>
): DayActivity[] {
  const totals = days.map((day) => day.reviews + day.newWords);
  const max = totals.reduce((acc, value) => (value > acc ? value : acc), 0);
  return days.map((day, index) => {
    const value = totals[index];
    let level: DayActivity["level"] = 0;
    if (value > 0) {
      const ratio = max > 0 ? value / max : 0;
      if (ratio >= 1) level = 4;
      else if (ratio > 0.5) level = 3;
      else if (ratio > 0.25) level = 2;
      else level = 1;
    }
    return { ...day, level };
  });
}

/**
 * 概览指标。
 * @param streak getStreak() 的结果（旧数据可能没有事件；streak 允许 null）
 */
export function buildOverview(
  words: WordEntry[],
  events: ReviewEvent[],
  streak: StreakLike | null,
  now: Date = new Date()
): StatsOverview {
  const nowMs = now.getTime();
  const todayKey = toLocalDateKey(now);
  const monthKey = toLocalMonthKey(now);
  const weekday = (now.getDay() + 6) % 7; // 周一 = 0
  const weekStartMs = startOfLocalDay(addLocalDays(startOfLocalDay(now), -weekday)).getTime();
  const recent7 = new Set(recentDateKeys(7, now));
  const recent30 = new Set(recentDateKeys(30, now));
  // 当前调度算法只读一次，避免每个词都读一次 localStorage
  const schedulerMode = getSchedulerMode();
  const overdueBeforeMs = nowMs - OVERDUE_DAYS * MS_PER_DAY;
  const forecastEndMs = nowMs + 7 * MS_PER_DAY;

  let newThisWeek = 0;
  let newThisMonth = 0;
  let mastered = 0;
  let due = 0;
  let overdue = 0;
  let dueForecast7d = 0;

  for (const word of words) {
    const createdKey = dateKeyFromIso(word.createdAt);
    const createdMs = safeTime(word.createdAt);
    if (
      !Number.isNaN(createdMs) &&
      createdMs >= weekStartMs &&
      createdMs <= nowMs
    ) {
      newThisWeek += 1;
    }
    if (createdKey && createdKey.slice(0, 7) === monthKey) {
      newThisMonth += 1;
    }
    // 已掌握口径跟随当前调度算法（FSRS 看稳定性阈值；无卡/阶梯看 stage）
    if (isMastered(word, schedulerMode)) {
      mastered += 1;
    }
    const dueMs = safeTime(word.nextReviewAt);
    if (Number.isNaN(dueMs)) continue;
    if (dueMs <= nowMs) {
      due += 1;
      if (dueMs < overdueBeforeMs) overdue += 1;
    } else if (dueMs <= forecastEndMs) {
      dueForecast7d += 1;
    }
  }

  let reviewedToday = 0;
  let reviewCount7d = 0;
  let reviewCount30d = 0;
  let known30d = 0;

  for (const event of events) {
    const key = dateKeyFromIso(event.reviewedAt);
    if (!key) continue;
    if (key === todayKey) reviewedToday += 1;
    if (recent7.has(key)) reviewCount7d += 1;
    if (recent30.has(key)) {
      reviewCount30d += 1;
      if (event.grade === "known") known30d += 1;
    }
  }

  return {
    totalWords: words.length,
    newThisWeek,
    newThisMonth,
    mastered,
    due,
    overdue,
    reviewedToday,
    reviewCount7d,
    reviewCount30d,
    accuracy30d: reviewCount30d > 0 ? known30d / reviewCount30d : null,
    dueForecast7d,
    streakCurrent: streak?.currentStreak ?? 0,
    streakLongest: streak?.longestStreak ?? 0,
  };
}

/** 按本地日期键把词条按 createdAt 分组（供月历/某天词单使用） */
export function groupWordsByDay(words: WordEntry[]): Map<string, WordEntry[]> {
  const map = new Map<string, WordEntry[]>();
  for (const word of words) {
    const key = dateKeyFromIso(word.createdAt);
    if (!key) continue;
    const list = map.get(key);
    if (list) list.push(word);
    else map.set(key, [word]);
  }
  return map;
}

/** 月历：42 格（周一开头）+ 每个日期键新增词数 */
export function buildMonthCalendar(
  words: WordEntry[],
  year: number,
  monthIndex: number,
  now: Date = new Date()
): { cells: CalendarCell[]; counts: Record<string, number> } {
  const cells = getCalendarGrid(year, monthIndex, now);
  const byDay = groupWordsByDay(words);
  const counts: Record<string, number> = {};
  for (const cell of cells) {
    counts[cell.key] = byDay.get(cell.key)?.length ?? 0;
  }
  return { cells, counts };
}

/**
 * 活动热力图：最近 `weeks` 周（含本周），升序，长度恒为 7*weeks，最后一格是今天。
 * level 按窗口内最大「复习数 + 新增词数」分 4 档。
 */
export function buildHeatmap(
  events: ReviewEvent[],
  words: WordEntry[],
  weeks = 12,
  now: Date = new Date()
): DayActivity[] {
  const safeWeeks = Number.isFinite(weeks) ? Math.max(1, Math.floor(weeks)) : 12;
  const dayCount = safeWeeks * 7;
  const start = startOfLocalDay(addLocalDays(startOfLocalDay(now), -(dayCount - 1)));
  const reviewsByDay = countByDateKey(events);
  const newWordsByDay = groupWordsByDay(words);

  const days: Array<{ dateKey: string; reviews: number; newWords: number }> = [];
  for (let i = 0; i < dayCount; i += 1) {
    const key = toLocalDateKey(addLocalDays(start, i));
    days.push({
      dateKey: key,
      reviews: reviewsByDay.get(key) ?? 0,
      newWords: newWordsByDay.get(key)?.length ?? 0,
    });
  }
  return withLevels(days);
}

/** 近 N 天趋势（升序，含今天），字段与热力图一致 */
export function buildTrend(
  events: ReviewEvent[],
  words: WordEntry[],
  days = 30,
  now: Date = new Date()
): DayActivity[] {
  const safeDays = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 30;
  const reviewsByDay = countByDateKey(events);
  const newWordsByDay = groupWordsByDay(words);
  const data = recentDateKeys(safeDays, now).map((key) => ({
    dateKey: key,
    reviews: reviewsByDay.get(key) ?? 0,
    newWords: newWordsByDay.get(key)?.length ?? 0,
  }));
  return withLevels(data);
}

/**
 * 复习阶段分布：阶段总数取「自定义复习间隔」长度（默认 8 个阶段），
 * 超出范围的旧数据归入最后阶段。
 */
export function stageDistribution(words: WordEntry[]): DistributionItem[] {
  const count = stageCount();
  const buckets = new Array<number>(count).fill(0);
  for (const word of words) {
    const raw = Number.isFinite(word.reviewStage) ? Math.trunc(word.reviewStage) : 0;
    const stage = Math.min(count - 1, Math.max(0, raw));
    buckets[stage] += 1;
  }
  return buckets.map((countInStage, index) => ({
    key: String(index),
    label: index === count - 1 ? `阶段 ${index + 1}（已掌握）` : `阶段 ${index + 1}`,
    count: countInStage,
  }));
}

/** 标签分布：Top N（默认 8），count 降序、同名按本地化字典序稳定排序 */
export function tagDistribution(words: WordEntry[], limit = 8): DistributionItem[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 8;
  if (safeLimit === 0) return [];
  const counts = new Map<string, number>();
  for (const word of words) {
    for (const rawTag of word.tags ?? []) {
      const tag = rawTag.trim();
      if (!tag) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
    .slice(0, safeLimit)
    .map(([tag, count]) => ({ key: tag, label: tag, count }));
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isXHost(host: string): boolean {
  return (
    host === "x.com" ||
    host.endsWith(".x.com") ||
    host === "twitter.com" ||
    host.endsWith(".twitter.com")
  );
}

/**
 * 来源分布：X (x.com/twitter.com) / 其他站点 / 手动录入（无 sourceUrl）。
 * 固定返回三项，顺序固定，便于 UI 稳定渲染。
 */
export function sourceDistribution(words: WordEntry[]): DistributionItem[] {
  let x = 0;
  let other = 0;
  let manual = 0;

  for (const word of words) {
    const url = typeof word.sourceUrl === "string" ? word.sourceUrl.trim() : "";
    if (!url) {
      manual += 1;
      continue;
    }
    const host = hostnameOf(url);
    if (host && isXHost(host)) x += 1;
    else other += 1;
  }

  return [
    { key: "x", label: "X (x.com)", count: x },
    { key: "other", label: "其他站点", count: other },
    { key: "manual", label: "手动录入", count: manual },
  ];
}

/** A–Z 首字母覆盖：固定 26 项，非字母开头不计入 */
export function alphabetCoverage(
  words: WordEntry[]
): Array<{ letter: string; count: number }> {
  const counts = new Map<string, number>();
  for (const word of words) {
    const first = (word.word ?? "").trim().charAt(0).toUpperCase();
    if (first.length !== 1) continue;
    const code = first.charCodeAt(0);
    if (code < 65 || code > 90) continue;
    counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return Array.from({ length: 26 }, (_, index) => {
    const letter = String.fromCharCode(65 + index);
    return { letter, count: counts.get(letter) ?? 0 };
  });
}

interface BadgeDefinition {
  id: string;
  title: string;
  description: string;
  target: number;
  progress: number;
}

/** 四组里程碑：收录 / 掌握 / 复习次数（近 30 天）/ 连续天数 */
export function computeBadges(overview: StatsOverview): Badge[] {
  const definitions: BadgeDefinition[] = [
    {
      id: "words-100",
      title: "小有收藏",
      description: "词库累计收录 100 个词",
      target: 100,
      progress: overview.totalWords,
    },
    {
      id: "words-500",
      title: "词汇富翁",
      description: "词库累计收录 500 个词",
      target: 500,
      progress: overview.totalWords,
    },
    {
      id: "words-1000",
      title: "千词斩",
      description: "词库累计收录 1000 个词",
      target: 1000,
      progress: overview.totalWords,
    },
    {
      id: "mastered-20",
      title: "初见成效",
      description: "20 个词达到最后复习阶段",
      target: 20,
      progress: overview.mastered,
    },
    {
      id: "mastered-50",
      title: "稳步掌握",
      description: "50 个词达到最后复习阶段",
      target: 50,
      progress: overview.mastered,
    },
    {
      id: "mastered-100",
      title: "百词成章",
      description: "100 个词达到最后复习阶段",
      target: 100,
      progress: overview.mastered,
    },
    {
      id: "reviews30d-100",
      title: "勤学不辍",
      description: "近 30 天累计复习 100 次",
      target: 100,
      progress: overview.reviewCount30d,
    },
    {
      id: "reviews30d-300",
      title: "复习达人",
      description: "近 30 天累计复习 300 次",
      target: 300,
      progress: overview.reviewCount30d,
    },
    {
      id: "streak-7",
      title: "七日之约",
      description: "连续复习 7 天",
      target: 7,
      progress: overview.streakCurrent,
    },
    {
      id: "streak-30",
      title: "月月坚持",
      description: "连续复习 30 天",
      target: 30,
      progress: overview.streakCurrent,
    },
    {
      id: "streak-100",
      title: "百日不怠",
      description: "连续复习 100 天",
      target: 100,
      progress: overview.streakCurrent,
    },
  ];

  return definitions.map((definition) => ({
    ...definition,
    unlocked: definition.progress >= definition.target,
  }));
}

/** FNV-1a：把日期键映射成稳定种子（同一天刷新页面抽到同一个词） */
function hashDateKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function hasMeaning(word: WordEntry): boolean {
  return typeof word.meaningCn === "string" && word.meaningCn.trim().length > 0;
}

/** 温故候选：已掌握/中后段，或 7 天以上没见面 */
function isRevisitCandidate(word: WordEntry, now: Date): boolean {
  if (word.reviewStage >= REVISIT_MIN_STAGE) return true;
  const base = word.lastReviewedAt ?? word.createdAt;
  if (!base) return false;
  return daysBetweenIso(base, now.toISOString()) >= REVISIT_IDLE_DAYS;
}

/**
 * 「温故」抽词：按当天日期键做稳定种子（同一天结果固定），
 * 优先中后段/久未复习的词；没有合适候选时退回任意有释义的词；词库为空返回 null。
 */
export function pickRevisitWord(
  words: WordEntry[],
  now: Date = new Date()
): WordEntry | null {
  const withMeaning = words.filter(hasMeaning);
  if (withMeaning.length === 0) return null;

  const preferred = withMeaning.filter((word) => isRevisitCandidate(word, now));
  const pool = preferred.length > 0 ? preferred : withMeaning;
  // 固定排序，保证 IndexedDB 读取顺序变化不影响"当天同一个词"
  const sorted = [...pool].sort((a, b) => a.id.localeCompare(b.id));
  return sorted[hashDateKey(toLocalDateKey(now)) % sorted.length];
}
