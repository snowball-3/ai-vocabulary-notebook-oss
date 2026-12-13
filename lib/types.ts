export type ReviewResult = "known" | "vague" | "unknown";

/** 复习调度算法：ladder = 原固定阶梯；fsrs = FSRS（推荐） */
export type SchedulerMode = "ladder" | "fsrs";

/**
 * 每个词的 FSRS 记忆状态（可序列化版本；ts-fsrs 的 Card 用 Date，这里统一存 ISO 字符串）。
 * 只在 fsrs 模式下写入/使用；切回 ladder 时保留不删，便于随时切回。
 */
export interface FsrsCardState {
  /** 下次到期时间（ISO） */
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  /** ts-fsrs State：0 New / 1 Learning / 2 Review / 3 Relearning */
  state: number;
  last_review?: string | null;
}

// ─────────────────────────────────────────────────────────────
// 本地词典（ECDICT 子集，见 docs/2026-11-07-ECDICT词典层-实现计划.md）
// ─────────────────────────────────────────────────────────────

export interface WordLexical {
  /** 柯林斯星级 1-5 */
  collins?: number;
  /** 是否牛津 3000 核心词 */
  oxford?: boolean;
  /** 考试标签：zk/gk/cet4/cet6/ky/ielts/toefl/gre */
  tags?: string[];
  /** BNC 词频排名（越小越常用） */
  bnc?: number;
  /** COCA/当代语料词频排名 */
  frq?: number;
  /** 词形变化（ECDICT exchange 解析出的形式） */
  forms?: string[];
}

// ─────────────────────────────────────────────────────────────
// AI 增强内容（v2：多例句 / 词族 / 短语 / 同反义词）
// ─────────────────────────────────────────────────────────────

/** AI 增强内容版本：6 = 含词族/短语/多例句/词根/补充义项/缺音标补全/语境精析/同义辨析/例句场景标签；旧词条更低 */
export const ENRICHMENT_VERSION = 6;

export interface ExampleSentence {
  en: string;
  cn?: string | null;
  /** v0.11：例句场景标签（如「科技产品说明」「日常对话」），AI 生成，可空 */
  sceneTag?: string | null;
}

/**
 * v0.11：语境精析 —— 只有收词时带原文/上下文才会生成。
 * 没有 context 时三个字段都可能为空，UI 整段不渲染。
 */
export interface WordContextAnalysis {
  /** 当前语境下锁定的词性与精确含义 */
  semanticLock: string;
  /** 语境色调：情感色彩 / 语域 / 正式度 */
  tone: string;
  /** 原句平替词：可替换且不改变语义的英文同义词（1–2 个） */
  replacements: string[];
}

/** v0.11：同义词微观辨析（target 为被比较的词，note 为差异说明） */
export interface WordSynonymNote {
  target: string;
  note: string;
}

/** 派生词族，例如 catastrophic → catastrophically(adv.) / catastrophical(adj.) */
export interface WordFamilyItem {
  word: string;
  pos?: string | null;
  meaningCn?: string | null;
}

/** 常见短语/固定搭配（带中文），例如 catastrophic failure → 灾难性故障 */
export interface PhraseItem {
  en: string;
  cn?: string | null;
}

/** AI 补全状态（词典层收词后异步补例句/记忆法） */
export type EnrichmentStatus = "pending" | "ready" | "failed";

export interface WordEntry {
  id: string;

  word: string;
  normalizedWord: string;
  partOfSpeech?: string | null;

  phoneticUs?: string | null;
  phoneticUk?: string | null;
  phoneticSource: "ai" | "dictionary" | "manual";

  meaningCn: string;
  /** v4：AI 补充的常见中文义项（不覆盖词典释义；与词典义重复的会被服务端去掉） */
  meaningCnExtra?: string[] | null;
  meaningEn?: string | null;

  exampleEn?: string | null;
  exampleCn?: string | null;
  /** v2：多例句（优先展示，旧词条可能没有） */
  examples?: ExampleSentence[] | null;

  collocations: string[];
  /** v0.11：常见搭配的双语版（en + cn）；旧词条只有 collocations 字符串数组 */
  collocationItems?: PhraseItem[] | null;
  /** v2：常见短语（带中文） */
  phrases?: PhraseItem[] | null;
  /** v2：派生词族 */
  wordFamily?: WordFamilyItem[] | null;
  /** v2：同义词/反义词（英文单词） */
  synonyms?: string[] | null;
  antonyms?: string[] | null;
  /** v0.11：语境精析（语义锁定 / 语境色调 / 原句平替词；无上下文时为空） */
  contextAnalysis?: WordContextAnalysis | null;
  /** v0.11：同义词微观辨析（与 synonyms 并列，前者是词表、后者是差异说明） */
  synonymNotes?: WordSynonymNote[] | null;
  /** v3：词根/词缀/词源的中文提示（不确定时为空） */
  etymology?: string | null;
  memoryTip?: string | null;

  /** AI 增强内容版本（3 = 词根/词族/短语/多例句；旧词条为空/2） */
  enrichmentVersion?: number | null;

  tags: string[];

  /** 收词来源（X 帖子 / 网页 URL），可选 */
  sourceUrl?: string | null;
  /** 收词时保存的最短上下文（≤280 字符），可选 */
  contextExcerpt?: string | null;

  uncertain: boolean;

  definitionSource: "deepseek" | "manual" | "dictionary";
  audioSource: "browser_tts" | "dictionary" | "none";

  /** 词典提供的词频/考试标签/词形等信息（来自 ECDICT 子集） */
  lexical?: WordLexical | null;
  /** AI 补全状态：词典命中先入库= pending；AI 补全成功= ready；失败= failed（可重试） */
  enrichmentStatus?: EnrichmentStatus | null;

  reviewStage: number;
  nextReviewAt: string;
  lastReviewedAt?: string | null;
  correctCount: number;
  wrongCount: number;

  /** FSRS 记忆状态（首次在 fsrs 模式下复习时惰性迁移生成；ladder 模式下可为空） */
  fsrs?: FsrsCardState | null;

  createdAt: string;
  updatedAt: string;
}

// ─────────────────────────────────────────────────────────────
// 收词箱（capture-first）：先落盘，再调 AI 补全
// ─────────────────────────────────────────────────────────────

export type CaptureStatus = "pending" | "failed";

export interface CaptureItem {
  id: string;
  /** 用户粘贴/输入的原始文本（已归一化清洗，见 lib/capture.ts） */
  text: string;
  normalizedWord: string;
  sourceUrl?: string | null;
  contextExcerpt?: string | null;
  status: CaptureStatus;
  attempts: number;
  /** 最近一次失败原因（展示给用户，不落服务端日志） */
  lastError?: string | null;
  /** 补全成功后对应的词条 id（成功后收词项会被删除，仅用于排错） */
  wordId?: string | null;
  createdAt: string;
  updatedAt: string;
}

// ─────────────────────────────────────────────────────────────
// 复习事件（append-only 日志，统计/未来 FSRS/同步的事实来源）
// ─────────────────────────────────────────────────────────────

export interface ReviewEvent {
  id: string;
  wordId: string;
  /** 词条拼写快照：即使词条被删，历史统计仍然可读 */
  word: string;
  grade: ReviewResult;
  /** 本地时间点（ISO） */
  reviewedAt: string;
  reviewStageBefore: number;
  reviewStageAfter: number;
  nextReviewAt: string;
  /** 本次安排的下次间隔（天） */
  intervalDays: number;
  /** 距离上次复习（或创建）经过的天数，用于将来算保留率 */
  elapsedDays: number;
  source?: "review" | "extra";
  /** 这次调度用的是哪种算法（便于以后按算法分别分析保留率） */
  scheduler?: SchedulerMode;
}

// ─────────────────────────────────────────────────────────────
// 备份 v2（导出/导入/快照共用）
// ─────────────────────────────────────────────────────────────

export const BACKUP_FORMAT = "ai-vocabulary-notebook";
export const BACKUP_VERSION = 2;

export interface BackupSettings {
  reviewIntervals?: number[];
  theme?: string;
  speechRate?: number;
  reminder?: { enabled: boolean; hour: number; minute: number };
}

export interface BackupStreak {
  currentStreak: number;
  lastReviewDate: string | null;
  longestStreak: number;
}

export interface BackupV2 {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  words: WordEntry[];
  settings: BackupSettings;
  streak: BackupStreak | null;
  /** 不可变复习事件日志（v2 之前的旧数据没有，允许为空数组） */
  reviewEvents: ReviewEvent[];
  /** 收词箱里尚未补全的项也一并导出，避免换设备丢词 */
  captureInbox?: CaptureItem[];
}
