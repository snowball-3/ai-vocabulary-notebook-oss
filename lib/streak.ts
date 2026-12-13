import { addLocalDays, toLocalDateKey } from "@/lib/date";

/**
 * 每日复习连击。
 *
 * 日界口径统一走 lib/date.ts 的本地日期（不再用 UTC `toISOString().slice(0,10)`）。
 * localStorage 键保持 "ai-vocab-streak" 不变：旧值里存的是 UTC 日期键，
 * 升级后最多在换日边界上少算/多算一天，随后自动恢复，不做数据迁移。
 */

const STREAK_KEY = "ai-vocab-streak";

export interface StreakData {
  currentStreak: number;
  lastReviewDate: string | null; // "YYYY-MM-DD"（本地时区）
  longestStreak: number;
}

function emptyStreak(): StreakData {
  return { currentStreak: 0, lastReviewDate: null, longestStreak: 0 };
}

function toCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

export function getStreak(): StreakData {
  if (typeof window === "undefined") return emptyStreak();
  try {
    const raw = localStorage.getItem(STREAK_KEY);
    if (!raw) return emptyStreak();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return emptyStreak();
    const record = parsed as Record<string, unknown>;
    return {
      currentStreak: toCount(record.currentStreak),
      lastReviewDate:
        typeof record.lastReviewDate === "string" && record.lastReviewDate
          ? record.lastReviewDate
          : null,
      longestStreak: toCount(record.longestStreak),
    };
  } catch {
    return emptyStreak();
  }
}

/**
 * 记录今天发生了一次复习（连击只在当天第一次调用时推进）。
 * @param now 可注入当前时间，便于测试；默认 new Date()
 */
export function recordReview(now: Date = new Date()): StreakData {
  const today = toLocalDateKey(now);
  const yesterday = toLocalDateKey(addLocalDays(now, -1));
  const streak = getStreak();

  if (streak.lastReviewDate === today) {
    return streak; // 今天已记录过，不重复推进
  }

  if (streak.lastReviewDate === yesterday) {
    streak.currentStreak += 1;
  } else {
    // 中断（或首次使用）：从 1 重新开始
    streak.currentStreak = 1;
  }

  streak.lastReviewDate = today;
  if (streak.currentStreak > streak.longestStreak) {
    streak.longestStreak = streak.currentStreak;
  }

  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(STREAK_KEY, JSON.stringify(streak));
    } catch {
      // 隐私模式等 localStorage 不可用时忽略，连击只影响展示
    }
  }
  return streak;
}
