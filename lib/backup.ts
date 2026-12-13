import { z } from "zod";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  ENRICHMENT_VERSION,
  type BackupSettings,
  type BackupStreak,
  type BackupV2,
  type CaptureItem,
  type EnrichmentStatus,
  type ExampleSentence,
  type FsrsCardState,
  type PhraseItem,
  type ReviewEvent,
  type WordEntry,
  type WordContextAnalysis,
  type WordFamilyItem,
  type WordLexical,
  type WordSynonymNote,
} from "@/lib/types";
import { ENRICH_LIMITS } from "@/lib/schema";
import { storage } from "@/lib/storage/indexeddb";
import { getReviewIntervals } from "@/lib/review";
import { getTheme } from "@/lib/theme";
import { getSpeechRate } from "@/lib/speech";
import { getReminderSettings } from "@/lib/notifications";
import { getStreak } from "@/lib/streak";
import { generateId, normalizeWord } from "@/lib/utils";

// ─────────────────────────────────────────────────────────────
// 对外类型（契约见 docs/2026-11-07-步骤1-实现计划.md §2.3）
// ─────────────────────────────────────────────────────────────

export interface BackupImportResult {
  added: number;
  updated: number;
  skipped: number;
  captureAdded: number;
  /** 本次新追加的复习事件数量（按 id 去重，只追加不修改） */
  eventsAdded: number;
  failed: { index: number; word?: string; reason: string }[];
}

export type ParseBackupResult =
  | { ok: true; data: BackupV2; source: "v1-array" | "v2"; warnings: string[] }
  | { ok: false; error: string };

const LAST_EXPORT_KEY = "ai-vocab-last-exported-at";

/** 警告太多时截断，避免 UI 一次渲染上千行 */
const MAX_WARNINGS = 60;

/** 逐条导入时 ≤5 份快照保留由 storage 内部保证；这里只要求写前快照成功 */
const IMPORT_SNAPSHOT_LABEL = "import:before";

// ─────────────────────────────────────────────────────────────
// 宽容解析：zod 对每个字段给默认值，解析失败字段回落默认
// ─────────────────────────────────────────────────────────────

const lenientWordSchema = z.object({
  id: z.string().catch(""),
  word: z.string().catch(""),
  normalizedWord: z.string().catch(""),
  partOfSpeech: z.string().nullish().catch(null),
  phoneticUs: z.string().nullish().catch(null),
  phoneticUk: z.string().nullish().catch(null),
  phoneticSource: z.enum(["ai", "dictionary", "manual"]).catch("ai"),
  meaningCn: z.string().catch(""),
  meaningEn: z.string().nullish().catch(null),
  exampleEn: z.string().nullish().catch(null),
  exampleCn: z.string().nullish().catch(null),
  collocations: z.array(z.string()).catch([]),
  memoryTip: z.string().nullish().catch(null),
  tags: z.array(z.string()).catch([]),
  sourceUrl: z.string().nullish().catch(null),
  contextExcerpt: z.string().nullish().catch(null),
  uncertain: z.boolean().catch(false),
  definitionSource: z.enum(["deepseek", "manual", "dictionary"]).catch("deepseek"),
  audioSource: z.enum(["browser_tts", "dictionary", "none"]).catch("browser_tts"),
  reviewStage: z.number().catch(0),
  nextReviewAt: z.string().catch(""),
  lastReviewedAt: z.string().nullish().catch(null),
  correctCount: z.number().catch(0),
  wrongCount: z.number().catch(0),
  createdAt: z.string().catch(""),
  updatedAt: z.string().catch(""),
});

type LenientWord = z.infer<typeof lenientWordSchema>;

const lenientCaptureSchema = z.object({
  id: z.string().catch(""),
  text: z.string().catch(""),
  normalizedWord: z.string().catch(""),
  sourceUrl: z.string().nullish().catch(null),
  contextExcerpt: z.string().nullish().catch(null),
  status: z.enum(["pending", "failed"]).catch("pending"),
  attempts: z.number().catch(0),
  lastError: z.string().nullish().catch(null),
  wordId: z.string().nullish().catch(null),
  createdAt: z.string().catch(""),
  updatedAt: z.string().catch(""),
});

const lenientSettingsSchema = z.object({
  reviewIntervals: z.array(z.number()).optional(),
  theme: z.string().optional(),
  speechRate: z.number().optional(),
  reminder: z
    .object({
      enabled: z.boolean().catch(false),
      hour: z.number().catch(9),
      minute: z.number().catch(0),
    })
    .optional(),
});

const lenientStreakSchema = z.object({
  currentStreak: z.number(),
  lastReviewDate: z.string().nullable(),
  longestStreak: z.number(),
});

/**
 * 复习事件：append-only 事实数据，比词条更严格——
 * 缺字段/类型不对的单条事件直接丢弃（不允许补默认值污染统计）。
 */
const lenientReviewEventSchema = z.object({
  id: z.string(),
  wordId: z.string(),
  word: z.string(),
  grade: z.enum(["known", "vague", "unknown"]),
  reviewedAt: z.string(),
  reviewStageBefore: z.number(),
  reviewStageAfter: z.number(),
  nextReviewAt: z.string(),
  intervalDays: z.number(),
  elapsedDays: z.number(),
  source: z.enum(["review", "extra"]).optional(),
  /** 本次调度算法（旧事件没有该字段，保留 undefined 表示未知） */
  scheduler: z.enum(["ladder", "fsrs"]).optional(),
});

/** FSRS 卡片：宽容校验，坏卡丢弃但词条照常导入 */
const lenientFsrsCardSchema = z.object({
  due: z.string(),
  stability: z.number(),
  difficulty: z.number(),
  elapsed_days: z.number(),
  scheduled_days: z.number(),
  learning_steps: z.number(),
  reps: z.number(),
  lapses: z.number(),
  state: z.number(),
  last_review: z.string().nullish(),
});

/** 词典附加信息（ECDICT 子集）：坏数据丢弃，不影响基础词条 */
const lenientLexicalSchema = z.object({
  collins: z.number().optional(),
  oxford: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  bnc: z.number().optional(),
  frq: z.number().optional(),
  forms: z.array(z.string()).optional(),
});

/** v1 备份可能缺失、需要补默认值的字段（仅用于提示，不影响解析） */
const DEFAULTABLE_KEYS = [
  "collocations",
  "tags",
  "uncertain",
  "definitionSource",
  "audioSource",
  "phoneticSource",
  "reviewStage",
  "nextReviewAt",
  "correctCount",
  "wrongCount",
  "createdAt",
  "updatedAt",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidDateString(value: string): boolean {
  return value.length > 0 && !Number.isNaN(new Date(value).getTime());
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function clampCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * FSRS 卡宽容校验：坏卡只丢弃卡片（warning），不整条失败——基础词条照常导入。
 * 所有日期统一成 UTC ISO，保证备份 round-trip 稳定。
 */
function sanitizeFsrsCard(
  raw: unknown,
  warnings: string[],
  label: string
): FsrsCardState | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) {
    warnings.push(`${label}FSRS 卡格式异常，已丢弃卡片（词条保留）`);
    return null;
  }
  const parsed = lenientFsrsCardSchema.safeParse(raw);
  if (!parsed.success) {
    warnings.push(`${label}FSRS 卡字段缺失或类型错误，已丢弃卡片（词条保留）`);
    return null;
  }
  const r = parsed.data;
  if (!isValidDateString(r.due)) {
    warnings.push(`${label}FSRS 卡 due 时间无效，已丢弃卡片（词条保留）`);
    return null;
  }
  const lastReview =
    typeof r.last_review === "string" && isValidDateString(r.last_review)
      ? new Date(r.last_review).toISOString()
      : null;
  return {
    due: new Date(r.due).toISOString(),
    stability: clampNumber(r.stability, 0, 36500),
    difficulty: clampNumber(r.difficulty, 1, 10),
    elapsed_days: clampCount(r.elapsed_days),
    scheduled_days: clampCount(r.scheduled_days),
    learning_steps: clampCount(r.learning_steps),
    reps: clampCount(r.reps),
    lapses: clampCount(r.lapses),
    state: Math.trunc(clampNumber(r.state, 0, 3)),
    last_review: lastReview,
  };
}

/**
 * 词典附加信息宽容校验：坏数据只丢 lexical（warning），词条照常导入。
 * 只接受已知字段，数字做合理范围裁剪，防止脏备份污染 UI。
 */
function sanitizeLexical(
  raw: unknown,
  warnings: string[],
  label: string
): WordLexical | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) {
    warnings.push(`${label}lexical 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const parsed = lenientLexicalSchema.safeParse(raw);
  if (!parsed.success) {
    warnings.push(`${label}lexical 字段缺失或类型错误，已忽略（词条保留）`);
    return null;
  }
  const data = parsed.data;
  const lexical: WordLexical = {};
  if (typeof data.collins === "number" && Number.isFinite(data.collins)) {
    const collins = Math.trunc(data.collins);
    if (collins >= 1 && collins <= 5) lexical.collins = collins;
  }
  if (data.oxford === true) lexical.oxford = true;
  if (Array.isArray(data.tags)) {
    const tags = data.tags
      .map((tag) => tag.trim().toLowerCase())
      .filter((tag) => tag.length > 0);
    if (tags.length > 0) {
      lexical.tags = Array.from(new Set(tags)).slice(0, 12);
    }
  }
  if (typeof data.bnc === "number" && Number.isFinite(data.bnc) && data.bnc > 0) {
    lexical.bnc = Math.trunc(data.bnc);
  }
  if (typeof data.frq === "number" && Number.isFinite(data.frq) && data.frq > 0) {
    lexical.frq = Math.trunc(data.frq);
  }
  if (Array.isArray(data.forms)) {
    const forms = data.forms
      .map((form) => form.trim())
      .filter((form) => form.length > 0);
    if (forms.length > 0) {
      lexical.forms = Array.from(new Set(forms)).slice(0, 16);
    }
  }
  return lexical;
}

function sanitizeEnrichmentStatus(
  raw: unknown,
  warnings: string[],
  label: string
): EnrichmentStatus | null {
  if (raw === undefined || raw === null) return null;
  if (raw === "pending" || raw === "ready" || raw === "failed") return raw;
  warnings.push(`${label}enrichmentStatus 无效，已忽略（词条保留）`);
  return null;
}

// ─────────────────────────────────────────────────────────────
// v0.3 AI 增强内容（多例句/词族/短语/同反义词）宽容校验
// ─────────────────────────────────────────────────────────────

function cleanEnrichText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function sanitizeExamples(
  raw: unknown,
  warnings: string[],
  label: string
): ExampleSentence[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}examples 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: ExampleSentence[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const en = cleanEnrichText(item.en, ENRICH_LIMITS.exampleEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      en,
      cn: cleanEnrichText(item.cn, ENRICH_LIMITS.exampleCn),
      sceneTag: cleanEnrichText(item.sceneTag, ENRICH_LIMITS.sceneTag),
    });
    if (out.length >= ENRICH_LIMITS.examples) break;
  }
  if (out.length === 0) {
    warnings.push(`${label}examples 无可用户条目，已忽略（词条保留）`);
    return null;
  }
  return out;
}

/** v0.11：常见搭配双语版（en + cn；旧备份没有该字段 → null，不告警） */
function sanitizeCollocationItems(
  raw: unknown,
  warnings: string[],
  label: string
): PhraseItem[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}collocationItems 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: PhraseItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const en = cleanEnrichText(item.en, ENRICH_LIMITS.collocation);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanEnrichText(item.cn, ENRICH_LIMITS.collocationCn) });
    if (out.length >= ENRICH_LIMITS.collocationItems) break;
  }
  return out.length > 0 ? out : null;
}

function sanitizeWordFamily(
  raw: unknown,
  warnings: string[],
  label: string
): WordFamilyItem[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}wordFamily 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: WordFamilyItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const word = cleanEnrichText(item.word, ENRICH_LIMITS.familyWord);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      word,
      pos: cleanEnrichText(item.pos, ENRICH_LIMITS.familyPos),
      meaningCn: cleanEnrichText(item.meaningCn, ENRICH_LIMITS.familyMeaning),
    });
    if (out.length >= ENRICH_LIMITS.wordFamily) break;
  }
  if (out.length === 0) {
    warnings.push(`${label}wordFamily 无可用户条目，已忽略（词条保留）`);
    return null;
  }
  return out;
}

function sanitizePhrases(
  raw: unknown,
  warnings: string[],
  label: string
): PhraseItem[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}phrases 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: PhraseItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const en = cleanEnrichText(item.en, ENRICH_LIMITS.phraseEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanEnrichText(item.cn, ENRICH_LIMITS.phraseCn) });
    if (out.length >= ENRICH_LIMITS.phrases) break;
  }
  if (out.length === 0) {
    warnings.push(`${label}phrases 无可用户条目，已忽略（词条保留）`);
    return null;
  }
  return out;
}

function sanitizeWordStringList(
  raw: unknown,
  maxItems: number,
  maxLength: number,
  warnings: string[],
  label: string,
  field: string
): string[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}${field} 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const word = cleanEnrichText(item, maxLength);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= maxItems) break;
  }
  if (out.length === 0) {
    warnings.push(`${label}${field} 无可用户条目，已忽略（词条保留）`);
    return null;
  }
  return out;
}

/**
 * enrichmentVersion：接受 1..ENRICHMENT_VERSION 的整数并原样保留（不自动升级）。
 * 旧 v2 备份导入后仍是 2，由补全/批量补全写入新版本；缺失 → undefined（不告警）。
 */
function sanitizeEnrichmentVersion(
  raw: unknown,
  warnings: string[],
  label: string
): number | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= ENRICHMENT_VERSION
  ) {
    return raw;
  }
  warnings.push(`${label}enrichmentVersion 无效，已忽略（词条保留）`);
  return null;
}

/** v0.8：词根/词源提示（trim + ≤120；空/缺失 → 不写入，坏类型 warning 后忽略） */
function sanitizeEtymology(
  raw: unknown,
  warnings: string[],
  label: string
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    warnings.push(`${label}etymology 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > ENRICH_LIMITS.etymology
    ? cleaned.slice(0, ENRICH_LIMITS.etymology)
    : cleaned;
}

/** v0.9：AI 补充义项（数组、≤4、每项 trim/≤120、忽略大小写去重；坏数据忽略） */
function sanitizeMeaningCnExtra(
  raw: unknown,
  warnings: string[],
  label: string
): string[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}meaningCnExtra 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const text =
      cleaned.length > ENRICH_LIMITS.meaningCnExtraLength
        ? cleaned.slice(0, ENRICH_LIMITS.meaningCnExtraLength)
        : cleaned;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= ENRICH_LIMITS.meaningCnExtra) break;
  }
  if (out.length === 0) {
    if (raw.length > 0) {
      warnings.push(`${label}meaningCnExtra 无可用户条目，已忽略（词条保留）`);
    }
    return null;
  }
  return out;
}

/** v0.11：语境精析（备份里是 camelCase；坏数据 warning 后忽略；全空 → null） */
function sanitizeContextAnalysis(
  raw: unknown,
  warnings: string[],
  label: string
): WordContextAnalysis | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) {
    warnings.push(`${label}contextAnalysis 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const semanticLock =
    cleanEnrichText(raw.semanticLock, ENRICH_LIMITS.semanticLock) ?? "";
  const tone = cleanEnrichText(raw.tone, ENRICH_LIMITS.tone) ?? "";
  const replacements: string[] = [];
  if (Array.isArray(raw.replacements)) {
    for (const item of raw.replacements) {
      const value = cleanEnrichText(item, ENRICH_LIMITS.replacement);
      if (!value) continue;
      if (replacements.some((existing) => existing.toLowerCase() === value.toLowerCase())) {
        continue;
      }
      replacements.push(value);
      if (replacements.length >= ENRICH_LIMITS.replacements) break;
    }
  }
  if (!semanticLock && !tone && replacements.length === 0) return null;
  return { semanticLock, tone, replacements };
}

/** v0.11：同义词微观辨析（坏项忽略；空 → null） */
function sanitizeSynonymNotes(
  raw: unknown,
  warnings: string[],
  label: string
): WordSynonymNote[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label}synonymNotes 字段格式异常，已忽略（词条保留）`);
    return null;
  }
  const seen = new Set<string>();
  const out: WordSynonymNote[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const target = cleanEnrichText(item.target, ENRICH_LIMITS.synonym);
    const note = cleanEnrichText(item.note, ENRICH_LIMITS.synonymNote);
    if (!target || !note) continue;
    const key = target.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ target, note });
    if (out.length >= ENRICH_LIMITS.synonymNotes) break;
  }
  return out.length > 0 ? out : null;
}

/** 新增强字段 → WordEntry 字段（空值不写入）；并派生旧 exampleEn/Cn 兜底 */
function collectEnrichmentFields(
  rawObj: Record<string, unknown>,
  warnings: string[],
  label: string,
  legacyExampleEn: string | null,
  legacyExampleCn: string | null
): Partial<WordEntry> {
  const examples = sanitizeExamples(rawObj.examples, warnings, label);
  const wordFamily = sanitizeWordFamily(rawObj.wordFamily, warnings, label);
  const phrases = sanitizePhrases(rawObj.phrases, warnings, label);
  const synonyms = sanitizeWordStringList(
    rawObj.synonyms,
    ENRICH_LIMITS.synonyms,
    ENRICH_LIMITS.synonym,
    warnings,
    label,
    "synonyms"
  );
  const antonyms = sanitizeWordStringList(
    rawObj.antonyms,
    ENRICH_LIMITS.antonyms,
    ENRICH_LIMITS.synonym,
    warnings,
    label,
    "antonyms"
  );
  const enrichmentVersion = sanitizeEnrichmentVersion(
    rawObj.enrichmentVersion,
    warnings,
    label
  );
  const etymology = sanitizeEtymology(rawObj.etymology, warnings, label);
  const meaningCnExtra = sanitizeMeaningCnExtra(
    rawObj.meaningCnExtra,
    warnings,
    label
  );
  const contextAnalysis = sanitizeContextAnalysis(
    rawObj.contextAnalysis,
    warnings,
    label
  );
  const synonymNotes = sanitizeSynonymNotes(rawObj.synonymNotes, warnings, label);
  const collocationItems = sanitizeCollocationItems(
    rawObj.collocationItems,
    warnings,
    label
  );

  const exampleEn = legacyExampleEn ?? examples?.[0]?.en ?? null;
  const exampleCn = legacyExampleCn ?? examples?.[0]?.cn ?? null;

  return {
    exampleEn,
    exampleCn,
    ...(examples ? { examples } : {}),
    ...(wordFamily ? { wordFamily } : {}),
    ...(phrases ? { phrases } : {}),
    ...(synonyms ? { synonyms } : {}),
    ...(antonyms ? { antonyms } : {}),
    ...(etymology ? { etymology } : {}),
    ...(meaningCnExtra ? { meaningCnExtra } : {}),
    ...(contextAnalysis ? { contextAnalysis } : {}),
    ...(synonymNotes ? { synonymNotes } : {}),
    ...(collocationItems ? { collocationItems } : {}),
    ...(enrichmentVersion !== null ? { enrichmentVersion } : {}),
  };
}

function finalizeWarnings(warnings: string[]): string[] {
  if (warnings.length <= MAX_WARNINGS) return warnings;
  return [
    ...warnings.slice(0, MAX_WARNINGS),
    `……另有 ${warnings.length - MAX_WARNINGS} 条警告未显示`,
  ];
}

/** v1 备份中 tags 缺失时的经典兼容；所有字段的补齐都在这里完成 */
function sanitizeImportedWord(
  raw: unknown,
  index: number,
  now: string,
  warnings: string[]
): WordEntry {
  const label = `第 ${index + 1} 条`;
  const parsed = lenientWordSchema.safeParse(raw);
  if (!parsed.success) {
    warnings.push(`${label}不是有效词条对象，导入时将判为失败`);
    return emptyWordEntry(now);
  }
  const r: LenientWord = parsed.data;
  const rawObj = isRecord(raw) ? raw : {};

  const missing: string[] = [];
  for (const key of DEFAULTABLE_KEYS) {
    if (rawObj[key] === undefined) missing.push(key);
  }

  // word / normalizedWord 至少一个可用，否则无法建词条
  let word = r.word.trim();
  const normalizedRaw = r.normalizedWord.trim();
  if (!word && normalizedRaw) word = normalizedRaw;

  let normalized = normalizeWord(normalizedRaw || word);
  if (!normalized && word) normalized = normalizeWord(word);

  const meaningCn = r.meaningCn.trim();
  if (!word || !normalized || !meaningCn) {
    warnings.push(`${label}缺少 word/normalizedWord/meaningCn，导入时将判为失败`);
  }

  let id = r.id.trim();
  if (!id) {
    id = generateId();
    missing.push("id");
  }

  const createdAt = isValidDateString(r.createdAt) ? r.createdAt : now;
  const updatedAt = isValidDateString(r.updatedAt) ? r.updatedAt : createdAt;

  const wordLabel = `${label}${word ? `「${word}」` : ""}`;
  if (missing.length > 0) {
    warnings.push(`${wordLabel}缺少字段 ${missing.join("、")}，已补默认值`);
  }

  const nextReviewAt = isValidDateString(r.nextReviewAt) ? r.nextReviewAt : now;
  // 词典附加信息 / AI 补全状态 / FSRS 卡 / v0.3 增强字段：坏数据只丢对应字段，基础词条照常导入
  const lexical = sanitizeLexical(rawObj.lexical, warnings, wordLabel);
  const enrichmentStatus = sanitizeEnrichmentStatus(
    rawObj.enrichmentStatus,
    warnings,
    wordLabel
  );
  const fsrs = sanitizeFsrsCard(rawObj.fsrs, warnings, wordLabel);
  const enrichmentFields = collectEnrichmentFields(
    rawObj,
    warnings,
    wordLabel,
    strOrNull(r.exampleEn),
    strOrNull(r.exampleCn)
  );

  return {
    id,
    word,
    normalizedWord: normalized,
    partOfSpeech: strOrNull(r.partOfSpeech),
    phoneticUs: strOrNull(r.phoneticUs),
    phoneticUk: strOrNull(r.phoneticUk),
    phoneticSource: r.phoneticSource,
    meaningCn,
    meaningEn: strOrNull(r.meaningEn),
    collocations: r.collocations,
    memoryTip: strOrNull(r.memoryTip),
    tags: r.tags,
    sourceUrl: strOrNull(r.sourceUrl),
    contextExcerpt: strOrNull(r.contextExcerpt),
    uncertain: r.uncertain,
    definitionSource: r.definitionSource,
    audioSource: r.audioSource,
    reviewStage: clampCount(r.reviewStage),
    nextReviewAt,
    lastReviewedAt: isValidDateString(r.lastReviewedAt ?? "")
      ? r.lastReviewedAt
      : null,
    correctCount: clampCount(r.correctCount),
    wrongCount: clampCount(r.wrongCount),
    createdAt,
    updatedAt,
    ...(fsrs ? { fsrs } : {}),
    ...(lexical ? { lexical } : {}),
    ...(enrichmentStatus ? { enrichmentStatus } : {}),
    ...enrichmentFields,
  };
}

/** 解析失败记录的占位词条：applyBackupImport 会按「缺少 word/meaningCn」判失败 */
function emptyWordEntry(now: string): WordEntry {
  return {
    id: generateId(),
    word: "",
    normalizedWord: "",
    partOfSpeech: null,
    phoneticUs: null,
    phoneticUk: null,
    phoneticSource: "ai",
    meaningCn: "",
    meaningEn: null,
    exampleEn: null,
    exampleCn: null,
    collocations: [],
    memoryTip: null,
    tags: [],
    sourceUrl: null,
    contextExcerpt: null,
    uncertain: false,
    definitionSource: "manual",
    audioSource: "none",
    reviewStage: 0,
    nextReviewAt: now,
    lastReviewedAt: null,
    correctCount: 0,
    wrongCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function sanitizeSettings(raw: unknown, warnings: string[]): BackupSettings {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) {
    warnings.push("settings 字段格式异常，已忽略");
    return {};
  }
  const parsed = lenientSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    warnings.push("settings 字段格式异常，已忽略");
    return {};
  }
  const out: BackupSettings = {};
  const intervals = parsed.data.reviewIntervals;
  if (
    Array.isArray(intervals) &&
    intervals.length >= 2 &&
    intervals.every((n) => Number.isFinite(n) && n >= 0)
  ) {
    out.reviewIntervals = intervals.map((n) => Math.trunc(n));
  }
  if (typeof parsed.data.theme === "string") out.theme = parsed.data.theme;
  if (typeof parsed.data.speechRate === "number" && Number.isFinite(parsed.data.speechRate)) {
    out.speechRate = parsed.data.speechRate;
  }
  if (parsed.data.reminder) {
    out.reminder = {
      enabled: parsed.data.reminder.enabled,
      hour: Math.min(23, Math.max(0, Math.trunc(parsed.data.reminder.hour))),
      minute: Math.min(59, Math.max(0, Math.trunc(parsed.data.reminder.minute))),
    };
  }
  return out;
}

function sanitizeStreak(raw: unknown, warnings: string[]): BackupStreak | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) {
    warnings.push("streak 字段格式异常，已忽略");
    return null;
  }
  const parsed = lenientStreakSchema.safeParse(raw);
  if (!parsed.success) {
    warnings.push("streak 字段格式异常，已忽略");
    return null;
  }
  return {
    currentStreak: clampCount(parsed.data.currentStreak),
    lastReviewDate:
      typeof parsed.data.lastReviewDate === "string"
        ? parsed.data.lastReviewDate
        : null,
    longestStreak: clampCount(parsed.data.longestStreak),
  };
}

function sanitizeCaptureInbox(
  raw: unknown,
  now: string,
  warnings: string[]
): CaptureItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warnings.push("captureInbox 字段格式异常，已忽略");
    return [];
  }
  const items: CaptureItem[] = [];
  raw.forEach((entry, index) => {
    const parsed = lenientCaptureSchema.safeParse(entry);
    if (!parsed.success) {
      warnings.push(`收词箱第 ${index + 1} 条格式异常，已忽略`);
      return;
    }
    const r = parsed.data;
    const text = r.text.trim();
    if (!text) {
      warnings.push(`收词箱第 ${index + 1} 条缺少文本，已忽略`);
      return;
    }
    const normalized = normalizeWord(r.normalizedWord || text);
    const createdAt = isValidDateString(r.createdAt) ? r.createdAt : now;
    items.push({
      id: r.id.trim() || generateId(),
      text,
      normalizedWord: normalized,
      sourceUrl: strOrNull(r.sourceUrl),
      contextExcerpt: strOrNull(r.contextExcerpt),
      status: r.status === "failed" ? "failed" : "pending",
      attempts: clampCount(r.attempts),
      lastError: strOrNull(r.lastError),
      wordId: strOrNull(r.wordId),
      createdAt,
      updatedAt: isValidDateString(r.updatedAt) ? r.updatedAt : createdAt,
    });
  });
  return items;
}

/** 事件里的天数做上限保护，避免异常值破坏统计/刻度 */
const MAX_EVENT_DAYS = 36500;

function sanitizeEventDays(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_EVENT_DAYS, Math.max(0, value));
}

/**
 * 复习事件宽容解析：坏事件逐条丢弃 + warning，不整体失败。
 * 事件是"事实"，缺关键字段时宁可不导入也不伪造。
 */
function sanitizeReviewEvents(
  raw: unknown,
  warnings: string[]
): ReviewEvent[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warnings.push("reviewEvents 字段格式异常，已忽略");
    return [];
  }
  const events: ReviewEvent[] = [];
  raw.forEach((entry, index) => {
    const parsed = lenientReviewEventSchema.safeParse(entry);
    if (!parsed.success) {
      warnings.push(`复习事件第 ${index + 1} 条字段缺失或类型错误，已丢弃`);
      return;
    }
    const r = parsed.data;
    const id = r.id.trim();
    const wordId = r.wordId.trim();
    const word = r.word.trim();
    if (!id || !wordId || !word) {
      warnings.push(`复习事件第 ${index + 1} 条缺少 id/wordId/word，已丢弃`);
      return;
    }
    if (!isValidDateString(r.reviewedAt) || !isValidDateString(r.nextReviewAt)) {
      warnings.push(`复习事件第 ${index + 1} 条时间字段无效，已丢弃`);
      return;
    }
    events.push({
      id,
      wordId,
      word,
      grade: r.grade,
      // 统一成 UTC ISO：reviewedAt 索引按字符串排序，混入 +08:00 之类的
      // 偏移格式会破坏"升序 = 时间序"的不变量
      reviewedAt: new Date(r.reviewedAt).toISOString(),
      reviewStageBefore: clampCount(r.reviewStageBefore),
      reviewStageAfter: clampCount(r.reviewStageAfter),
      nextReviewAt: new Date(r.nextReviewAt).toISOString(),
      intervalDays: Math.round(sanitizeEventDays(r.intervalDays) * 100) / 100,
      elapsedDays: Math.floor(sanitizeEventDays(r.elapsedDays)),
      source: r.source === "extra" ? "extra" : "review",
      // 旧事件没有 scheduler：保留 undefined，不伪造算法归属
      ...(r.scheduler ? { scheduler: r.scheduler } : {}),
    });
  });
  return events;
}

// ─────────────────────────────────────────────────────────────
// 解析备份 JSON（兼容 v1 裸数组）
// ─────────────────────────────────────────────────────────────

export function parseBackupJson(text: string): ParseBackupResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "文件不是有效的 JSON，请选择本应用导出的备份文件" };
  }

  const now = new Date().toISOString();
  const warnings: string[] = [];

  // ── v1：裸数组 ──
  if (Array.isArray(raw)) {
    warnings.push("检测到 v1 裸数组备份，已升级为 v2 内存结构（无 settings/streak）");
    const words = raw.map((entry, index) =>
      sanitizeImportedWord(entry, index, now, warnings)
    );
    return {
      ok: true,
      source: "v1-array",
      warnings: finalizeWarnings(warnings),
      data: {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt: now,
        words,
        settings: {},
        streak: null,
        reviewEvents: [],
        captureInbox: [],
      },
    };
  }

  if (!isRecord(raw)) {
    return { ok: false, error: "备份文件格式无法识别：期望 v2 对象或 v1 词条数组" };
  }

  // ── v2：envelope ──
  if (typeof raw.format === "string" && raw.format !== BACKUP_FORMAT) {
    return {
      ok: false,
      error: `不是本应用的备份文件（format=${raw.format}）`,
    };
  }

  const version = typeof raw.version === "number" ? raw.version : undefined;
  if (version !== undefined && version > BACKUP_VERSION) {
    return {
      ok: false,
      error: `备份版本 v${version} 高于当前支持的 v${BACKUP_VERSION}，请升级应用后再导入`,
    };
  }

  if (!Array.isArray(raw.words)) {
    if (typeof raw.format === "string") {
      return {
        ok: false,
        error: "备份文件缺少 words 数组，可能已损坏",
      };
    }
    return {
      ok: false,
      error: "无法识别的备份格式：既不是 v1 词条数组，也没有 v2 的 words 数组",
    };
  }

  if (version === undefined) {
    warnings.push("备份缺少 version 字段，已按 v2 兼容解析");
  }
  if (typeof raw.format !== "string") {
    warnings.push("备份缺少 format 字段，已按本应用 v2 格式解析");
  }
  if (typeof raw.exportedAt !== "string" || !isValidDateString(raw.exportedAt)) {
    warnings.push("备份缺少有效的 exportedAt，已使用当前时间");
  }
  if (raw.captureInbox === undefined) {
    warnings.push("备份不含 captureInbox 收词箱数据");
  }
  if (raw.settings === undefined) {
    warnings.push("备份不含 settings 字段");
  }

  const words = raw.words.map((entry, index) =>
    sanitizeImportedWord(entry, index, now, warnings)
  );
  const captureInbox = sanitizeCaptureInbox(raw.captureInbox, now, warnings);
  // settings/streak/reviewEvents 的 warning 必须在 finalizeWarnings 之前产生，否则截断时会被漏掉
  const settings = sanitizeSettings(raw.settings, warnings);
  const streak = sanitizeStreak(raw.streak, warnings);
  const reviewEvents = sanitizeReviewEvents(raw.reviewEvents, warnings);

  return {
    ok: true,
    source: "v2",
    warnings: finalizeWarnings(warnings),
    data: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt:
        typeof raw.exportedAt === "string" && isValidDateString(raw.exportedAt)
          ? raw.exportedAt
          : now,
      words,
      settings,
      streak,
      reviewEvents,
      captureInbox,
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 导出
// ─────────────────────────────────────────────────────────────

/** 从页面已有的 localStorage 读取设置（不导入，仅随文件导出） */
function readLocalSettings(): BackupSettings {
  const intervals = getReviewIntervals();
  const reminder = getReminderSettings();
  return {
    reviewIntervals: intervals,
    theme: getTheme(),
    speechRate: getSpeechRate(),
    reminder: {
      enabled: reminder.enabled,
      hour: reminder.hour,
      minute: reminder.minute,
    },
  };
}

function readLocalStreak(): BackupStreak | null {
  const streak = getStreak();
  if (
    typeof streak.currentStreak !== "number" ||
    typeof streak.longestStreak !== "number"
  ) {
    return null;
  }
  return {
    currentStreak: streak.currentStreak,
    lastReviewDate: streak.lastReviewDate ?? null,
    longestStreak: streak.longestStreak,
  };
}

export async function buildBackupV2(): Promise<BackupV2> {
  const [words, captureInbox, reviewEvents] = await Promise.all([
    storage.exportWords(),
    storage.getCaptureItems(),
    storage.getReviewEvents(),
  ]);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    words,
    settings: readLocalSettings(),
    streak: readLocalStreak(),
    reviewEvents,
    captureInbox,
  };
}

export function serializeBackup(backup: BackupV2): string {
  // 强制写正确的 format/version，避免调用方拼错导致导出文件无法回导
  const normalized: BackupV2 = {
    ...backup,
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt:
      typeof backup.exportedAt === "string" && backup.exportedAt
        ? backup.exportedAt
        : new Date().toISOString(),
    reviewEvents: Array.isArray(backup.reviewEvents) ? backup.reviewEvents : [],
    captureInbox: Array.isArray(backup.captureInbox) ? backup.captureInbox : [],
  };
  return JSON.stringify(normalized, null, 2);
}

function localDateStamp(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function backupFileName(): string {
  return `ai-vocabulary-${localDateStamp()}.json`;
}

/** 仅浏览器环境可用；非浏览器直接 no-op（由调用方决定是否提示） */
export function downloadBackupFile(backup: BackupV2): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const json = serializeBackup(backup);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = backupFileName();
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ─────────────────────────────────────────────────────────────
// 导入（写前自动快照；逐条失败不中断）
// ─────────────────────────────────────────────────────────────

interface WordValidation {
  ok: boolean;
  word?: WordEntry;
  reason?: string;
}

/** 导入前再校验一次（parse 阶段已清洗，但 apply 可能被 UI 直接用类型对象调用） */
function validateWordForImport(raw: WordEntry): WordValidation {
  if (!isRecord(raw)) return { ok: false, reason: "词条数据不是对象" };
  const word = typeof raw.word === "string" ? raw.word.trim() : "";
  const meaningCn = typeof raw.meaningCn === "string" ? raw.meaningCn.trim() : "";
  if (!word) return { ok: false, reason: "缺少 word 字段" };
  if (!meaningCn) return { ok: false, reason: "缺少 meaningCn 中文释义" };

  const now = new Date().toISOString();
  const normalizedInput =
    typeof raw.normalizedWord === "string" ? raw.normalizedWord.trim() : "";
  const normalized = normalizeWord(normalizedInput || word);
  if (!normalized) return { ok: false, reason: "归一化后的单词为空" };

  const createdAt = isValidDateString(raw.createdAt ?? "") ? raw.createdAt : now;
  const updatedAt = isValidDateString(raw.updatedAt ?? "") ? raw.updatedAt : createdAt;
  // 兜底清洗（parse 阶段已带 warning 清洗过一遍）：坏字段丢弃、词条保留
  const fsrs = sanitizeFsrsCard(raw.fsrs, [], "");
  const lexical = sanitizeLexical(raw.lexical, [], "");
  const enrichmentStatus = sanitizeEnrichmentStatus(
    raw.enrichmentStatus,
    [],
    ""
  );
  const enrichmentFields = collectEnrichmentFields(
    raw as unknown as Record<string, unknown>,
    [],
    "",
    strOrNull(raw.exampleEn),
    strOrNull(raw.exampleCn)
  );

  return {
    ok: true,
    word: {
      id: typeof raw.id === "string" && raw.id ? raw.id : generateId(),
      word,
      normalizedWord: normalized,
      partOfSpeech: strOrNull(raw.partOfSpeech),
      phoneticUs: strOrNull(raw.phoneticUs),
      phoneticUk: strOrNull(raw.phoneticUk),
      phoneticSource:
        raw.phoneticSource === "dictionary" || raw.phoneticSource === "manual"
          ? raw.phoneticSource
          : "ai",
      meaningCn,
      meaningEn: strOrNull(raw.meaningEn),
      collocations: Array.isArray(raw.collocations)
        ? raw.collocations.filter((c): c is string => typeof c === "string")
        : [],
      memoryTip: strOrNull(raw.memoryTip),
      tags: Array.isArray(raw.tags)
        ? raw.tags.filter((t): t is string => typeof t === "string")
        : [],
      sourceUrl: strOrNull(raw.sourceUrl),
      contextExcerpt: strOrNull(raw.contextExcerpt),
      uncertain: raw.uncertain === true,
      definitionSource:
        raw.definitionSource === "manual"
          ? "manual"
          : raw.definitionSource === "dictionary"
            ? "dictionary"
            : "deepseek",
      audioSource:
        raw.audioSource === "dictionary" || raw.audioSource === "none"
          ? raw.audioSource
          : "browser_tts",
      reviewStage: clampCount(raw.reviewStage ?? 0),
      nextReviewAt: isValidDateString(raw.nextReviewAt ?? "")
        ? raw.nextReviewAt
        : now,
      lastReviewedAt: isValidDateString(raw.lastReviewedAt ?? "")
        ? raw.lastReviewedAt
        : null,
      correctCount: clampCount(raw.correctCount ?? 0),
      wrongCount: clampCount(raw.wrongCount ?? 0),
      createdAt,
      updatedAt,
      ...(fsrs ? { fsrs } : {}),
      ...(lexical ? { lexical } : {}),
      ...(enrichmentStatus ? { enrichmentStatus } : {}),
      ...enrichmentFields,
    },
  };
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) {
    if (error.message === "DUPLICATE") return "与本地词条重复";
    if (error.message === "NOT_FOUND") return "本地词条不存在";
    return error.message;
  }
  return "未知错误";
}

/**
 * apply 阶段的兜底校验：parse 已过滤过一遍，这里防止 UI 直接把类型对象传进来。
 * 返回 null 表示该事件不可写入（跳过并记入 failed）。
 */
function eventForImport(raw: Record<string, unknown>): ReviewEvent | null {
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const wordId = typeof raw.wordId === "string" ? raw.wordId.trim() : "";
  const word = typeof raw.word === "string" ? raw.word.trim() : "";
  const grade =
    raw.grade === "known" || raw.grade === "vague" || raw.grade === "unknown"
      ? raw.grade
      : null;
  const reviewedAt = typeof raw.reviewedAt === "string" ? raw.reviewedAt : "";
  const nextReviewAt = typeof raw.nextReviewAt === "string" ? raw.nextReviewAt : "";
  if (
    !id ||
    !wordId ||
    !word ||
    !grade ||
    !isValidDateString(reviewedAt) ||
    !isValidDateString(nextReviewAt)
  ) {
    return null;
  }
  const before =
    typeof raw.reviewStageBefore === "number" ? raw.reviewStageBefore : null;
  const after =
    typeof raw.reviewStageAfter === "number" ? raw.reviewStageAfter : null;
  const interval =
    typeof raw.intervalDays === "number" ? raw.intervalDays : null;
  const elapsed = typeof raw.elapsedDays === "number" ? raw.elapsedDays : null;
  if (before === null || after === null || interval === null || elapsed === null) {
    return null;
  }
  return {
    id,
    wordId,
    word,
    grade,
    // 与 parse 阶段一致：统一 UTC ISO，保证 reviewedAt 索引升序 = 时间序
    reviewedAt: new Date(reviewedAt).toISOString(),
    reviewStageBefore: clampCount(before),
    reviewStageAfter: clampCount(after),
    nextReviewAt: new Date(nextReviewAt).toISOString(),
    intervalDays: Math.round(sanitizeEventDays(interval) * 100) / 100,
    elapsedDays: Math.floor(sanitizeEventDays(elapsed)),
    source: raw.source === "extra" ? "extra" : "review",
    // 保留事件原本的调度算法（缺失则不写，旧事件保持"未知"）
    ...(raw.scheduler === "ladder" || raw.scheduler === "fsrs"
      ? { scheduler: raw.scheduler }
      : {}),
  };
}

export async function applyBackupImport(
  data: BackupV2
): Promise<BackupImportResult> {
  if (!isRecord(data) || !Array.isArray(data.words)) {
    throw new Error("导入数据格式不正确：缺少 words 数组");
  }

  const result: BackupImportResult = {
    added: 0,
    updated: 0,
    skipped: 0,
    captureAdded: 0,
    eventsAdded: 0,
    failed: [],
  };

  // 1) 写前快照：必须成功，否则整体中止（原有数据一条不动）
  try {
    await storage.createSnapshot(IMPORT_SNAPSHOT_LABEL, readLocalSettings());
  } catch {
    throw new Error("导入前自动快照创建失败，已中止导入（原有数据未改动）");
  }

  // 2) 词条：按 normalizedWord 幂等合并（updatedAt 新者胜、保留本地 id）
  //    单条失败只记录，不中断后续导入
  for (let index = 0; index < data.words.length; index++) {
    const rawWord = data.words[index] as unknown as WordEntry;
    const checked = validateWordForImport(rawWord);
    if (!checked.ok || !checked.word) {
      result.failed.push({
        index,
        word: isRecord(rawWord) ? strOrNull(rawWord.word) ?? undefined : undefined,
        reason: checked.reason ?? "词条数据不完整",
      });
      continue;
    }
    try {
      const stats = await storage.importWords([checked.word]);
      result.added += stats.added;
      result.updated += stats.updated;
      result.skipped += stats.skipped;
    } catch (error) {
      result.failed.push({
        index,
        word: checked.word.word,
        reason: describeError(error),
      });
    }
  }

  // 3) 收词箱：与词库/收词箱按 normalizedWord 去重后追加；不导入 settings/streak
  try {
    const [existingCaptures, wordsAfterImport] = await Promise.all([
      storage.getCaptureItems(),
      storage.exportWords(),
    ]);
    const captureNormalized = new Set(
      existingCaptures.map((item) => item.normalizedWord)
    );
    const wordNormalized = new Set(
      wordsAfterImport.map((word) => word.normalizedWord)
    );
    const incoming = Array.isArray(data.captureInbox) ? data.captureInbox : [];
    const now = new Date().toISOString();

    for (let index = 0; index < incoming.length; index++) {
      const item = incoming[index] as CaptureItem;
      const text = typeof item?.text === "string" ? item.text.trim() : "";
      const normalized = normalizeWord(
        typeof item?.normalizedWord === "string" && item.normalizedWord.trim()
          ? item.normalizedWord
          : text
      );
      // 失败清单的 index 用「词条数 + 收词箱序号」区分来源，避免与词条索引混淆
      const reportIndex = data.words.length + index;
      if (!text || !normalized) {
        result.failed.push({
          index: reportIndex,
          reason: "收词项缺少文本，已跳过",
        });
        continue;
      }
      if (wordNormalized.has(normalized) || captureNormalized.has(normalized)) {
        continue;
      }
      const createdAt =
        typeof item.createdAt === "string" && isValidDateString(item.createdAt)
          ? item.createdAt
          : now;
      const captureItem: CaptureItem = {
        id: generateId(),
        text,
        normalizedWord: normalized,
        sourceUrl: strOrNull(item.sourceUrl),
        contextExcerpt: strOrNull(item.contextExcerpt),
        status: item.status === "failed" ? "failed" : "pending",
        attempts: clampCount(
          typeof item.attempts === "number" ? item.attempts : 0
        ),
        lastError: strOrNull(item.lastError),
        wordId: null,
        createdAt,
        updatedAt: now,
      };
      try {
        await storage.addCaptureItem(captureItem);
        result.captureAdded += 1;
        captureNormalized.add(normalized);
      } catch (error) {
        result.failed.push({
          index: reportIndex,
          word: text,
          reason: `收词项导入失败：${describeError(error)}`,
        });
      }
    }
  } catch (error) {
    result.failed.push({
      index: data.words.length,
      reason: `收词箱导入失败：${describeError(error)}`,
    });
  }

  // 4) 复习事件：append-only 日志，只按 id 去重追加，绝不修改/删除已有事件
  try {
    const existingEvents = await storage.getReviewEvents();
    const seenIds = new Set(existingEvents.map((event) => event.id));
    const incoming = Array.isArray(data.reviewEvents) ? data.reviewEvents : [];
    const captureCount = Array.isArray(data.captureInbox)
      ? data.captureInbox.length
      : 0;
    // 失败清单 index 继续排在「词条数 + 收词箱数」之后，与前面两类来源区分
    const eventIndexBase = data.words.length + captureCount;

    for (let index = 0; index < incoming.length; index++) {
      const rawEvent = incoming[index] as unknown;
      if (!isRecord(rawEvent)) {
        result.failed.push({
          index: eventIndexBase + index,
          reason: "复习事件格式异常，已跳过",
        });
        continue;
      }
      const id = typeof rawEvent.id === "string" ? rawEvent.id.trim() : "";
      if (!id) {
        result.failed.push({
          index: eventIndexBase + index,
          reason: "复习事件缺少 id，已跳过",
        });
        continue;
      }
      if (seenIds.has(id)) continue; // 幂等：重复导入同一文件不重复追加
      const event = eventForImport(rawEvent);
      if (!event) {
        result.failed.push({
          index: eventIndexBase + index,
          word: typeof rawEvent.word === "string" ? rawEvent.word : undefined,
          reason: "复习事件字段不完整，已跳过",
        });
        continue;
      }
      try {
        await storage.addReviewEvent(event);
        seenIds.add(event.id);
        result.eventsAdded += 1;
      } catch (error) {
        result.failed.push({
          index: eventIndexBase + index,
          word: event.word,
          reason: `复习事件导入失败：${describeError(error)}`,
        });
      }
    }
  } catch (error) {
    result.failed.push({
      index: data.words.length,
      reason: `复习事件读取失败：${describeError(error)}`,
    });
  }

  return result;
}

// ─────────────────────────────────────────────────────────────
// 导出时间记录（设置页展示「距上次导出 N 天」）
// ─────────────────────────────────────────────────────────────

export function getLastExportedAt(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(LAST_EXPORT_KEY);
    if (raw && isValidDateString(raw)) return raw;
  } catch {
    // localStorage 不可用时返回 null
  }
  return null;
}

export function markExportedAt(iso?: string): void {
  if (typeof window === "undefined") return;
  const value = iso && isValidDateString(iso) ? iso : new Date().toISOString();
  try {
    localStorage.setItem(LAST_EXPORT_KEY, value);
  } catch {
    // 隐私模式等 localStorage 不可用的场景：静默失败，不影响导出本身
  }
}
