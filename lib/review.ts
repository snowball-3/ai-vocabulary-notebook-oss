import type { ReviewResult } from "@/lib/types";

export const DEFAULT_INTERVALS_DAYS = [0, 1, 2, 4, 7, 15, 30, 60];
export const REVIEW_INTERVALS_DAYS = DEFAULT_INTERVALS_DAYS;

const INTERVALS_KEY = "ai-vocab-review-intervals";

export function getReviewIntervals(): number[] {
  if (typeof window === "undefined") return [...DEFAULT_INTERVALS_DAYS];
  try {
    const raw = localStorage.getItem(INTERVALS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length >= 2 && parsed.every((n: unknown) => typeof n === "number" && n >= 0)) {
        return parsed;
      }
    }
  } catch { /* ignore */ }
  return [...DEFAULT_INTERVALS_DAYS];
}

export function saveReviewIntervals(intervals: number[]): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(INTERVALS_KEY, JSON.stringify(intervals));
}

export function getEffectiveIntervals(): number[] {
  return getReviewIntervals();
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function calculateNextReview(
  currentStage: number,
  result: ReviewResult,
  now = new Date()
) {
  const intervals = getEffectiveIntervals();
  if (result === "known") {
    const nextStage = Math.min(currentStage + 1, intervals.length - 1);
    return {
      reviewStage: nextStage,
      nextReviewAt: addDays(now, intervals[nextStage]).toISOString(),
    };
  }

  if (result === "vague") {
    return {
      reviewStage: currentStage,
      nextReviewAt: addDays(now, 1).toISOString(),
    };
  }

  return {
    reviewStage: 0,
    nextReviewAt: addDays(now, 1).toISOString(),
  };
}
