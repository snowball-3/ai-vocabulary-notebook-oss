import {
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type Grade as FsrsGrade,
} from "ts-fsrs";
import { daysBetweenIso } from "@/lib/date";
import { calculateNextReview, getReviewIntervals } from "@/lib/review";
import type {
  FsrsCardState,
  ReviewResult,
  SchedulerMode,
  WordEntry,
} from "@/lib/types";

/**
 * 复习调度模块（数据层）。
 *
 * - ladder：原固定阶梯（lib/review.ts），保留作回滚开关；
 * - fsrs：ts-fsrs@5.4.2，默认模式；每个词首次在 fsrs 下复习时惰性迁移出卡片。
 *
 * 约定：卡片日期一律 ISO 字符串（types.ts 的 FsrsCardState），与 IndexedDB/备份
 * 的 JSON 序列化保持一致；切换算法不删任何数据。
 */

export const SCHEDULER_STORAGE_KEY = "ai-vocab-scheduler";
export const DEFAULT_SCHEDULER_MODE: SchedulerMode = "fsrs";

/** 已掌握阈值：FSRS 稳定性 ≥ 21 天（约 3 周记忆强度） */
export const FSRS_MASTERED_STABILITY = 21;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** FSRS 参数（计划 §0 冻结，调整需同步文档与验收） */
const FSRS_PARAMETERS = {
  request_retention: 0.9,
  maximum_interval: 365,
  enable_fuzz: true,
  enable_short_term: true,
  learning_steps: ["1m", "10m"] as const,
  relearning_steps: ["10m"] as const,
};

/** 三键 → FSRS 评分：认识=Good、模糊=Hard、不认识=Again */
const GRADE_TO_RATING: Record<ReviewResult, FsrsGrade> = {
  known: Rating.Good,
  vague: Rating.Hard,
  unknown: Rating.Again,
};

const scheduler = fsrs(generatorParameters({ ...FSRS_PARAMETERS }));

// ─────────────────────────────────────────────────────────────
// 模式开关（localStorage；SSR / 隐私模式回退默认）
// ─────────────────────────────────────────────────────────────

export function isSchedulerMode(value: unknown): value is SchedulerMode {
  return value === "ladder" || value === "fsrs";
}

export function getSchedulerMode(): SchedulerMode {
  if (typeof window === "undefined") return DEFAULT_SCHEDULER_MODE;
  try {
    const raw = localStorage.getItem(SCHEDULER_STORAGE_KEY);
    if (isSchedulerMode(raw)) return raw;
  } catch {
    // localStorage 不可用（隐私模式等）回退默认
  }
  return DEFAULT_SCHEDULER_MODE;
}

export function setSchedulerMode(mode: SchedulerMode): void {
  if (!isSchedulerMode(mode) || typeof window === "undefined") return;
  try {
    localStorage.setItem(SCHEDULER_STORAGE_KEY, mode);
  } catch {
    // 写不进去只影响当前会话的持久化，不抛错打断 UI
  }
}

// ─────────────────────────────────────────────────────────────
// 阶梯规则 / 序列化互转
// ─────────────────────────────────────────────────────────────

function isValidIso(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !Number.isNaN(new Date(value).getTime())
  );
}

function lastStageIndex(): number {
  return Math.max(0, getReviewIntervals().length - 1);
}

function intervalAtStage(stage: number): number {
  const intervals = getReviewIntervals();
  if (intervals.length === 0) return 0;
  const index = Math.min(
    Math.max(0, Math.trunc(Number.isFinite(stage) ? stage : 0)),
    intervals.length - 1
  );
  return intervals[index];
}

function clampDifficulty(value: number): number {
  if (!Number.isFinite(value)) return 5;
  return Math.min(10, Math.max(1, value));
}

function normalizeState(value: number): State {
  const int = Math.trunc(Number.isFinite(value) ? value : 0);
  if (int === State.Learning || int === State.Review || int === State.Relearning) {
    return int;
  }
  return State.New;
}

function roundTo2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/** FsrsCardState（ISO 字符串）→ ts-fsrs Card（Date） */
function cardFromState(state: FsrsCardState): Card {
  return {
    due: new Date(state.due),
    stability: Math.max(0, Number(state.stability) || 0),
    difficulty: clampDifficulty(Number(state.difficulty)),
    elapsed_days: Math.max(0, Math.trunc(Number(state.elapsed_days) || 0)),
    scheduled_days: Math.max(0, Math.trunc(Number(state.scheduled_days) || 0)),
    learning_steps: Math.max(0, Math.trunc(Number(state.learning_steps) || 0)),
    reps: Math.max(0, Math.trunc(Number(state.reps) || 0)),
    lapses: Math.max(0, Math.trunc(Number(state.lapses) || 0)),
    state: normalizeState(Number(state.state)),
    last_review: isValidIso(state.last_review)
      ? new Date(state.last_review)
      : undefined,
  };
}

/** ts-fsrs Card（Date）→ FsrsCardState（ISO 字符串） */
function stateFromCard(card: Card): FsrsCardState {
  return {
    due: card.due.toISOString(),
    stability: roundTo2(card.stability),
    difficulty: clampDifficulty(card.difficulty),
    elapsed_days: Math.max(0, Math.trunc(card.elapsed_days)),
    scheduled_days: Math.max(0, Math.trunc(card.scheduled_days)),
    learning_steps: Math.max(0, Math.trunc(card.learning_steps)),
    reps: Math.max(0, Math.trunc(card.reps)),
    lapses: Math.max(0, Math.trunc(card.lapses)),
    state: card.state,
    last_review: card.last_review ? card.last_review.toISOString() : null,
  };
}

/**
 * 惰性迁移（计划 §2）：
 * 用旧阶梯状态拼出一张合理的 FSRS 卡片，避免批量改库。
 */
export function migrateWordToFsrs(word: WordEntry, now: Date = new Date()): FsrsCardState {
  const reviewStage = Number.isFinite(word.reviewStage)
    ? Math.trunc(word.reviewStage)
    : 0;
  const scheduledDays = Math.max(0, Math.trunc(intervalAtStage(reviewStage)));
  const elapsedDaysRaw = daysBetweenIso(
    word.lastReviewedAt ?? word.createdAt,
    now.toISOString()
  );
  const elapsedDays = Math.max(0, elapsedDaysRaw);
  const correct = Math.max(0, Math.trunc(Number(word.correctCount) || 0));
  const wrong = Math.max(0, Math.trunc(Number(word.wrongCount) || 0));

  const migrated: FsrsCardState = {
    due: isValidIso(word.nextReviewAt) ? word.nextReviewAt : now.toISOString(),
    stability: Math.max(scheduledDays, elapsedDays, 1),
    difficulty: clampDifficulty(5 + (wrong - correct) * 0.2),
    elapsed_days: elapsedDays,
    scheduled_days: scheduledDays,
    learning_steps: 0,
    reps: correct + wrong,
    lapses: wrong,
    state: reviewStage > 0 ? State.Review : State.New,
    last_review: isValidIso(word.lastReviewedAt) ? word.lastReviewedAt : null,
  };
  return migrated;
}

/** fsrs 模式下按牌面推进 stage（仅兼容展示/回退；FSRS 以卡片为准） */
function nextReviewStage(current: number, grade: ReviewResult): number {
  const stage = Math.max(
    0,
    Math.trunc(Number.isFinite(current) ? current : 0)
  );
  const last = lastStageIndex();
  if (grade === "known") return Math.min(stage + 1, last);
  if (grade === "unknown") return 0;
  return Math.min(stage, last);
}

function hasFiniteNumber(value: unknown): boolean {
  return Number.isFinite(Number(value));
}

/** 卡片可用性校验：避免同步/旧版本留下的半坏卡片让复习永久失败 */
function isUsableFsrsState(state: FsrsCardState | null | undefined): state is FsrsCardState {
  if (!state || !isValidIso(state.due)) return false;
  if (
    !hasFiniteNumber(state.stability) ||
    !hasFiniteNumber(state.difficulty) ||
    !hasFiniteNumber(state.elapsed_days) ||
    !hasFiniteNumber(state.scheduled_days) ||
    !hasFiniteNumber(state.learning_steps) ||
    !hasFiniteNumber(state.reps) ||
    !hasFiniteNumber(state.lapses)
  ) {
    return false;
  }
  const cardState = Number(state.state);
  if (![State.New, State.Learning, State.Review, State.Relearning].includes(cardState)) {
    return false;
  }
  // ts-fsrs 要求非 New 状态的 stability > 0（stability=0 的 Learning/Review 卡片会抛
  // FSRSValidationError: Invalid memory state），并需要有效的 last_review。
  if (cardState !== State.New) {
    if (!(Number(state.stability) > 0)) return false;
    if (!isValidIso(state.last_review)) return false;
  }
  if (state.last_review != null && !isValidIso(state.last_review)) return false;
  return true;
}

function cardForWord(word: WordEntry, now: Date): Card {
  // 卡片损坏（如 due/数值非法）时按迁移规则重建，避免脏数据让复习永久失败
  if (isUsableFsrsState(word.fsrs)) return cardFromState(word.fsrs);
  return cardFromState(migrateWordToFsrs(word, now));
}

// ─────────────────────────────────────────────────────────────
// 对外：排期 / 预览 / 已掌握
// ─────────────────────────────────────────────────────────────

export interface ScheduledReview {
  scheduler: SchedulerMode;
  nextReviewAt: string;
  reviewStage: number;
  fsrsCard: FsrsCardState | null;
}

export interface GradePreview {
  /** 下次到期（ISO） */
  due: string;
  /** 人类可读间隔："10 分钟" / "1 天" / "2 个月" */
  label: string;
  /** 间隔天数（分钟级为小数，便于排序/调试） */
  days: number;
}

function formatIntervalLabel(diffMs: number): string {
  if (!Number.isFinite(diffMs)) return "—";
  const minutes = Math.max(1, diffMs / (60 * 1000));
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)} 小时`;
  const days = hours / 24;
  if (days < 30) return `${Math.round(days)} 天`;
  return `${Math.round(days / 30)} 个月`;
}

function toPreview(due: Date, now: Date): GradePreview {
  const diffMs = due.getTime() - now.getTime();
  return {
    due: due.toISOString(),
    label: formatIntervalLabel(diffMs),
    days: roundTo2(diffMs / MS_PER_DAY),
  };
}

/**
 * 按当前算法计算下一次复习。
 * fsrs 模式下若词条还没有 FSRS 卡片，会先惰性迁移（不写库，写入由调用方完成）。
 */
export function scheduleReview(
  word: WordEntry,
  grade: ReviewResult,
  now: Date = new Date()
): ScheduledReview {
  const mode = getSchedulerMode();
  if (mode === "fsrs") {
    try {
      const result = scheduler.next(cardForWord(word, now), now, GRADE_TO_RATING[grade]);
      const fsrsCard = stateFromCard(result.card);
      return {
        scheduler: "fsrs",
        nextReviewAt: fsrsCard.due,
        reviewStage: nextReviewStage(word.reviewStage, grade),
        fsrsCard,
      };
    } catch (error) {
      // 兜底：单个词条 FSRS 数据异常时回退阶梯，绝不把复习卡死
      console.warn("[scheduler] FSRS 排期失败，已回退阶梯", word.word, error);
    }
  }

  const { reviewStage, nextReviewAt } = calculateNextReview(
    word.reviewStage,
    grade,
    now
  );
  return {
    scheduler: "ladder",
    nextReviewAt,
    reviewStage,
    // ladder 模式下保留已有卡片（不删数据），但不更新它
    fsrsCard: word.fsrs ?? null,
  };
}

/** 三档预览：复习按钮显示「认识 · 3 天」等 */
export function previewReview(
  word: WordEntry,
  now: Date = new Date()
): Record<ReviewResult, GradePreview> {
  const grades: ReviewResult[] = ["known", "vague", "unknown"];
  const previews = {} as Record<ReviewResult, GradePreview>;

  if (getSchedulerMode() === "fsrs") {
    try {
      const repeat = scheduler.repeat(cardForWord(word, now), now);
      for (const grade of grades) {
        previews[grade] = toPreview(repeat[GRADE_TO_RATING[grade]].card.due, now);
      }
      return previews;
    } catch (error) {
      // 预览失败同样回退阶梯，保证评分按钮能显示间隔
      console.warn("[scheduler] FSRS 预览失败，已回退阶梯", word.word, error);
    }
  }

  for (const grade of grades) {
    const scheduled = calculateNextReview(word.reviewStage, grade, now);
    previews[grade] = toPreview(new Date(scheduled.nextReviewAt), now);
  }
  return previews;
}

/**
 * 已掌握判定：
 * - fsrs 模式且已有卡片：stability ≥ 21 天；
 * - 无卡片 / ladder 模式：沿用原 stage 规则（达到最后阶段）。
 */
export function isMastered(
  word: WordEntry,
  mode: SchedulerMode = getSchedulerMode()
): boolean {
  if (mode === "fsrs" && word.fsrs) {
    return word.fsrs.stability >= FSRS_MASTERED_STABILITY;
  }
  return word.reviewStage >= lastStageIndex();
}
