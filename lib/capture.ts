import { z } from "zod";
import {
  ENRICH_LIMITS,
  lookupWordSchema,
  type LookupWordResult,
} from "@/lib/schema";
import { dictEntryToWordFields, lookupDict, type DictEntry } from "@/lib/dict";
import { storage } from "@/lib/storage/indexeddb";
import {
  ENRICHMENT_VERSION,
  type CaptureItem,
  type ExampleSentence,
  type PhraseItem,
  type WordContextAnalysis,
  type WordEntry,
  type WordFamilyItem,
  type WordSynonymNote,
} from "@/lib/types";
import { generateId, normalizeWord } from "@/lib/utils";

// ─────────────────────────────────────────────────────────────
// 对外类型与常量（契约见 docs/2026-11-07-步骤1-实现计划.md §2.4）
// ─────────────────────────────────────────────────────────────

export const MAX_CAPTURE_TEXT_LENGTH = 120;
export const MAX_CONTEXT_LENGTH = 280;

/** 复用现有服务端代理的补全超时；超时后收词项保留可重试 */
const LOOKUP_TIMEOUT_MS = 30_000;

/** sourceUrl 上限，避免异常长 URL 撑爆 IndexedDB / 卡片布局 */
const MAX_SOURCE_URL_LENGTH = 2048;

const OFFLINE_MESSAGE = "当前处于离线状态，已保留在收词箱，联网后可重试";
const KEEP_INBOX_HINT = "已保留在收词箱，可稍后重试";

export interface CaptureInput {
  text: string;
  sourceUrl?: string | null;
  contextExcerpt?: string | null;
}

export interface CaptureEnqueueResult {
  item: CaptureItem;
  /**
   * 非空表示词库中已存在该词：此时 item 只是未落盘的占位对象，
   * UI 应提示并跳转 /words/<id>，不要调用 enrichCaptureItem(item.id)。
   */
  duplicateWordId: string | null;
}

export type CaptureSource = "dictionary" | "ai";

export type CaptureEnrichResult =
  | {
      ok: true;
      item: CaptureItem;
      word: WordEntry;
      /** 词条来源：本地词典命中 / AI 全量生成 */
      source: CaptureSource;
      /** 例句/记忆法是否已补齐（词典命中后 AI 补全失败时为 false，但词条已入库） */
      enriched: boolean;
      enrichError?: string;
    }
  | {
      ok: false;
      item: CaptureItem;
      error: string;
      source?: CaptureSource;
      enriched?: boolean;
      enrichError?: string;
    };

/** enrichWordWithAi 的结果：失败时也返回词条（已标记 enrichmentStatus=failed） */
export type EnrichWordResult =
  | { ok: true; word: WordEntry }
  | { ok: false; word: WordEntry; error: string };

// ─────────────────────────────────────────────────────────────
// 文本清洗与校验
// ─────────────────────────────────────────────────────────────

/** 零宽字符 / 方向控制符：粘贴 X 帖子时常见 */
const ZERO_WIDTH_PATTERN =
  /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
/** 其余控制字符（\t\n\r 已先替换为空格） */
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** 首尾引号（含中英文引号、书名号） */
const EDGE_QUOTE_PATTERN = /^["'`“”‘’「」『』«»]+|["'`“”‘’「」『』«»]+$/g;

/**
 * 清洗收词文本：去零宽/控制符 → 归一空白 → 去首尾引号 → 截断到 120。
 * 注意：不做小写化（保留词条展示原文），归一化关键词另见 toLookupWord。
 */
export function normalizeCaptureText(raw: string): string {
  if (typeof raw !== "string") return "";
  let text = raw
    .replace(/[\t\n\r\u00a0\u2028\u2029]+/g, " ")
    .replace(ZERO_WIDTH_PATTERN, "")
    .replace(CONTROL_PATTERN, "")
    // 弯引号/弯撇号统一成 ASCII，方便同一单词去重
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(EDGE_QUOTE_PATTERN, "").trim();
  if (text.length > MAX_CAPTURE_TEXT_LENGTH) {
    text = text.slice(0, MAX_CAPTURE_TEXT_LENGTH).trim();
  }
  return text;
}

/** 清洗后是否合法：1..MAX 字符且至少包含 1 个英文字母 */
export function isValidCaptureText(text: string): boolean {
  const normalized = normalizeCaptureText(text);
  if (!normalized || normalized.length > MAX_CAPTURE_TEXT_LENGTH) return false;
  return /[a-zA-Z]/.test(normalized);
}

/**
 * 用于查重/落库的归一化关键词：小写 + 去掉首尾非字母数字字符
 * （书签脚本/复制常把 "abandon," "“abandon”" 一起带进来）
 */
function toLookupWord(text: string): string {
  const lowered = normalizeWord(text);
  return lowered.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
}

function sanitizeContextExcerpt(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(CONTROL_PATTERN, " ")
    .replace(ZERO_WIDTH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > MAX_CONTEXT_LENGTH
    ? cleaned.slice(0, MAX_CONTEXT_LENGTH).trim()
    : cleaned;
}

function sanitizeSourceUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SOURCE_URL_LENGTH) return null;
  // 只接受 http(s)，避免把 javascript:/data: 等危险协议带进词条
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

// ─────────────────────────────────────────────────────────────
// 收词：先落盘（立即返回），AI 补全由调用方异步触发
// ─────────────────────────────────────────────────────────────

export async function enqueueCapture(
  input: CaptureInput
): Promise<CaptureEnqueueResult> {
  const text = normalizeCaptureText(input?.text ?? "");
  if (!isValidCaptureText(text)) {
    throw new Error("INVALID_CAPTURE");
  }

  const normalizedWord = toLookupWord(text) || normalizeWord(text);
  const now = new Date().toISOString();
  const baseItem: CaptureItem = {
    id: generateId(),
    text,
    normalizedWord,
    sourceUrl: sanitizeSourceUrl(input?.sourceUrl),
    contextExcerpt: sanitizeContextExcerpt(input?.contextExcerpt),
    status: "pending",
    attempts: 0,
    lastError: null,
    wordId: null,
    createdAt: now,
    updatedAt: now,
  };

  // 1) 词库已有该词：不建收词项，返回重复词 id（UI 提示并跳转）
  const existingWord = await storage.getWordByNormalizedWord(normalizedWord);
  if (existingWord) {
    return { item: baseItem, duplicateWordId: existingWord.id };
  }

  // 2) 收词箱已有同一词：直接返回已有项（pending 可继续补全 / failed 可重试），不重复落盘
  const inbox = await storage.getCaptureItems();
  const existingItem = inbox.find(
    (candidate) => candidate.normalizedWord === normalizedWord
  );
  if (existingItem) {
    return { item: existingItem, duplicateWordId: null };
  }

  // 3) 新建 pending 并立即落盘
  await storage.addCaptureItem(baseItem);
  return { item: baseItem, duplicateWordId: null };
}

// ─────────────────────────────────────────────────────────────
// AI 补全
// ─────────────────────────────────────────────────────────────

const API_ERROR_MESSAGES: Record<string, string> = {
  MISSING_API_KEY: "服务器未配置 AI 密钥，暂时无法补全，已保留在收词箱",
  DEEPSEEK_TIMEOUT: `AI 补全超时，${KEEP_INBOX_HINT}`,
  INVALID_INPUT: "收词文本无效，无法补全",
  JSON_PARSE_ERROR: `AI 返回内容无法解析，${KEEP_INBOX_HINT}`,
  SCHEMA_VALIDATION_ERROR: `AI 返回内容不完整，${KEEP_INBOX_HINT}`,
};

/** 例句/记忆法补全（词典命中后的第二阶段）的错误提示 */
const ENRICH_ERROR_MESSAGES: Record<string, string> = {
  MISSING_API_KEY: "服务器未配置 AI 密钥，无法补全例句",
  DEEPSEEK_TIMEOUT: "例句补全超时（30 秒），请稍后重试",
  INVALID_INPUT: "词条信息无效，无法补全例句",
  DEEPSEEK_ERROR: "AI 服务暂时不可用，请稍后重试",
  JSON_PARSE_ERROR: "AI 返回内容无法解析，请稍后重试",
  SCHEMA_VALIDATION_ERROR: "AI 返回内容不完整，请稍后重试",
};

const ENRICH_TIMEOUT_MS = 30_000;
const ENRICH_OFFLINE_MESSAGE = "当前处于离线状态，无法补全例句，联网后可重试";

const enrichWordResponseSchema = z.object({
  example_en: z.string().catch(""),
  example_cn: z.string().catch(""),
  examples: z
    .array(
      z.object({
        en: z.string(),
        cn: z.string().nullish().catch(null),
        // v0.11：📌 场景标签（旧服务端没有该字段 → null）
        scene_tag: z.string().nullish().catch(null),
      })
    )
    .catch([]),
  word_family: z
    .array(
      z.object({
        word: z.string(),
        pos: z.string().nullish().catch(null),
        meaning_cn: z.string().nullish().catch(null),
      })
    )
    .catch([]),
  phrases: z
    .array(z.object({ en: z.string(), cn: z.string().nullish().catch(null) }))
    .catch([]),
  synonyms: z.array(z.string()).catch([]),
  antonyms: z.array(z.string()).catch([]),
  // v0.11：常见搭配双语版（旧服务端没有该字段 → 空数组）
  collocation_items: z
    .array(z.object({ en: z.string(), cn: z.string().nullish().catch(null) }))
    .catch([]),
  meaning_en: z.string().nullish().catch(null),
  memory_tip: z.string().nullish().catch(null),
  // v0.8：中文词根/词源提示（旧服务端没有该字段 → null，不阻塞补全）
  etymology: z.string().nullish().catch(null),
  // v0.9：AI 补充中文义项（旧服务端/坏响应 → 空数组，不阻塞补全）
  meaning_cn_extra: z.array(z.string()).catch([]),
  // v0.10：AI 补的 IPA（仅缺音标时返回；旧服务端没有该字段 → null）
  phonetic_us: z.string().nullish().catch(null),
  phonetic_uk: z.string().nullish().catch(null),
  collocations: z.array(z.string()).catch([]),
  // v0.11：语境精析 / 同义辨析（旧服务端没有这些字段 → null / 空数组，不阻塞补全）
  context_analysis: z
    .object({
      semantic_lock: z.string().catch(""),
      tone: z.string().nullish().catch(null),
      contextual_synonyms: z.array(z.string()).catch([]),
    })
    .nullish()
    .catch(null),
  synonym_notes: z
    .array(z.object({ target: z.string(), note: z.string() }))
    .catch([]),
  uncertain: z.boolean().catch(false),
});

type EnrichWordResponse = z.infer<typeof enrichWordResponseSchema>;


// ─────────────────────────────────────────────────────────────
// v0.3：AI 增强字段映射（snake_case payload → WordEntry camelCase 字段）
// ─────────────────────────────────────────────────────────────

/** 兼容 lookup-word / enrich-word 两种 snake_case 响应的最小结构 */
export interface SnakeEnrichmentPayload {
  example_en?: string | null;
  example_cn?: string | null;
  examples?: Array<{
    en?: string | null;
    cn?: string | null;
    scene_tag?: string | null;
  }> | null;
  word_family?: Array<{
    word?: string | null;
    pos?: string | null;
    meaning_cn?: string | null;
  }> | null;
  phrases?: Array<{ en?: string | null; cn?: string | null }> | null;
  synonyms?: unknown[] | null;
  antonyms?: unknown[] | null;
  /** v0.8：词根/词源提示 */
  etymology?: string | null;
  /** v0.9：AI 补充中文义项（enrich-word 才有） */
  meaning_cn_extra?: unknown[] | null;
  /** v0.11：语境精析（有原文时才有值） */
  context_analysis?: {
    semantic_lock?: string | null;
    tone?: string | null;
    contextual_synonyms?: unknown[] | null;
  } | null;
  /** v0.11：同义词微观辨析 */
  synonym_notes?: Array<{ target?: string | null; note?: string | null }> | null;
  /** v0.11：常见搭配双语版 */
  collocation_items?: Array<{ en?: string | null; cn?: string | null }> | null;
}

function cleanFieldText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/** v0.10：AI IPA 清洗（去两端斜杠/方括号/空白，≤64；空/非字符串 → null） */
const MAX_AI_PHONETIC_LENGTH = 64;

function cleanPhoneticField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const stripped = value
    .replace(/^[\s/\[\]]+/, "")
    .replace(/[\s/\[\]]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return null;
  return stripped.length > MAX_AI_PHONETIC_LENGTH
    ? stripped.slice(0, MAX_AI_PHONETIC_LENGTH)
    : stripped;
}

function cleanFieldList(
  raw: unknown,
  maxItems: number,
  maxLength: number
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const value = cleanFieldText(item, maxLength);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

function mapExamples(payload: SnakeEnrichmentPayload): ExampleSentence[] {
  const out: ExampleSentence[] = [];
  const seen = new Set<string>();
  const raw = Array.isArray(payload.examples) ? payload.examples : [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const en = cleanFieldText(item.en, ENRICH_LIMITS.exampleEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      en,
      cn: cleanFieldText(item.cn, ENRICH_LIMITS.exampleCn),
      sceneTag: cleanFieldText(item.scene_tag, ENRICH_LIMITS.sceneTag),
    });
    if (out.length >= ENRICH_LIMITS.examples) break;
  }
  if (out.length === 0) {
    const legacyEn = cleanFieldText(payload.example_en, ENRICH_LIMITS.exampleEn);
    if (legacyEn) {
      out.push({
        en: legacyEn,
        cn: cleanFieldText(payload.example_cn, ENRICH_LIMITS.exampleCn),
      });
    }
  }
  return out;
}

function mapWordFamily(payload: SnakeEnrichmentPayload): WordFamilyItem[] {
  const out: WordFamilyItem[] = [];
  const seen = new Set<string>();
  const raw = Array.isArray(payload.word_family) ? payload.word_family : [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const word = cleanFieldText(item.word, ENRICH_LIMITS.familyWord);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      word,
      pos: cleanFieldText(item.pos, ENRICH_LIMITS.familyPos),
      meaningCn: cleanFieldText(item.meaning_cn, ENRICH_LIMITS.familyMeaning),
    });
    if (out.length >= ENRICH_LIMITS.wordFamily) break;
  }
  return out;
}

function mapPhrases(payload: SnakeEnrichmentPayload): PhraseItem[] {
  const out: PhraseItem[] = [];
  const seen = new Set<string>();
  const raw = Array.isArray(payload.phrases) ? payload.phrases : [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const en = cleanFieldText(item.en, ENRICH_LIMITS.phraseEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanFieldText(item.cn, ENRICH_LIMITS.phraseCn) });
    if (out.length >= ENRICH_LIMITS.phrases) break;
  }
  return out;
}

/** v0.9：AI 补充中文义项（trim/≤120/去重，最多 4 条；空 → undefined，不写入词条） */
function mapMeaningCnExtra(payload: SnakeEnrichmentPayload): string[] | undefined {
  if (!Array.isArray(payload.meaning_cn_extra)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of payload.meaning_cn_extra) {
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
  return out.length > 0 ? out : undefined;
}

/** v0.11：常见搭配双语版（en + cn；去重/上限；空 → undefined） */
function mapCollocationItems(
  payload: SnakeEnrichmentPayload
): PhraseItem[] | undefined {
  const raw = payload.collocation_items;
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: PhraseItem[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const en = cleanFieldText(item.en, ENRICH_LIMITS.collocation);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanFieldText(item.cn, ENRICH_LIMITS.collocationCn) });
    if (out.length >= ENRICH_LIMITS.collocationItems) break;
  }
  return out.length > 0 ? out : undefined;
}

/** v0.11：语境精析（snake_case → camelCase；空 → undefined，不写库） */
function mapContextAnalysis(
  payload: SnakeEnrichmentPayload
): WordContextAnalysis | undefined {
  const raw = payload.context_analysis;
  if (typeof raw !== "object" || raw === null) return undefined;
  const semanticLock = cleanFieldText(raw.semantic_lock, ENRICH_LIMITS.semanticLock);
  const tone = cleanFieldText(raw.tone, ENRICH_LIMITS.tone);
  const replacements =
    cleanFieldList(
      raw.contextual_synonyms,
      ENRICH_LIMITS.replacements,
      ENRICH_LIMITS.replacement
    ) ?? [];
  if (!semanticLock && !tone && replacements.length === 0) return undefined;
  return {
    semanticLock: semanticLock ?? "",
    tone: tone ?? "",
    replacements,
  };
}

/** v0.11：同义词微观辨析（去空/去重/上限；空 → undefined） */
function mapSynonymNotes(
  payload: SnakeEnrichmentPayload
): WordSynonymNote[] | undefined {
  const raw = payload.synonym_notes;
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: WordSynonymNote[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const target = cleanFieldText(item.target, ENRICH_LIMITS.synonym);
    const note = cleanFieldText(item.note, ENRICH_LIMITS.synonymNote);
    if (!target || !note) continue;
    const key = target.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ target, note });
    if (out.length >= ENRICH_LIMITS.synonymNotes) break;
  }
  return out.length > 0 ? out : undefined;
}

/**
 * snake_case 增强字段 → WordEntry 的 camelCase 字段（含旧 exampleEn/Cn 派生）。
 * 空数组不写入（保持 undefined）；enrichmentVersion 使用 ENRICHMENT_VERSION
 * （当前 4，新词条自动带 v4 标记，旧词条不会被自动升级）。
 */
export function lookupResultToEnrichmentFields(
  payload: SnakeEnrichmentPayload
): Partial<WordEntry> {
  const examples = mapExamples(payload);
  const wordFamily = mapWordFamily(payload);
  const phrases = mapPhrases(payload);
  const synonyms = cleanFieldList(
    payload.synonyms,
    ENRICH_LIMITS.synonyms,
    ENRICH_LIMITS.synonym
  );
  const antonyms = cleanFieldList(
    payload.antonyms,
    ENRICH_LIMITS.antonyms,
    ENRICH_LIMITS.synonym
  );
  // v0.8：词根/词源（trim + ≤120；空/缺失 → null）
  const etymology = cleanFieldText(payload.etymology, ENRICH_LIMITS.etymology);
  // v0.9：补充义项（enrich-word 才有；lookup 全量路径缺省 → undefined）
  const meaningCnExtra = mapMeaningCnExtra(payload);

  const legacyExampleEn = cleanFieldText(
    payload.example_en,
    ENRICH_LIMITS.exampleEn
  );
  const legacyExampleCn = cleanFieldText(
    payload.example_cn,
    ENRICH_LIMITS.exampleCn
  );

  // v0.11：语境精析 / 同义辨析 / 搭配双语
  const contextAnalysis = mapContextAnalysis(payload);
  const synonymNotes = mapSynonymNotes(payload);
  const collocationItems = mapCollocationItems(payload);

  const fields: Partial<WordEntry> = {
    exampleEn: legacyExampleEn ?? examples[0]?.en ?? null,
    exampleCn: legacyExampleCn ?? examples[0]?.cn ?? null,
    etymology,
    enrichmentVersion: ENRICHMENT_VERSION,
  };
  if (examples.length > 0) fields.examples = examples;
  if (wordFamily.length > 0) fields.wordFamily = wordFamily;
  if (phrases.length > 0) fields.phrases = phrases;
  if (synonyms) fields.synonyms = synonyms;
  if (antonyms) fields.antonyms = antonyms;
  if (meaningCnExtra) fields.meaningCnExtra = meaningCnExtra;
  if (contextAnalysis) fields.contextAnalysis = contextAnalysis;
  if (synonymNotes) fields.synonymNotes = synonymNotes;
  if (collocationItems) fields.collocationItems = collocationItems;
  return fields;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

async function readApiError(
  response: Response,
  fallback: string,
  messages: Record<string, string> = API_ERROR_MESSAGES
): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && isRecord(body.error)) {
      const code = typeof body.error.code === "string" ? body.error.code : "";
      const mapped = messages[code];
      if (mapped) return mapped;
    }
  } catch {
    // 响应不是 JSON 时使用 fallback
  }
  return fallback;
}

type LookupOutcome =
  | { ok: true; data: LookupWordResult }
  | { ok: false; error: string };

async function requestLookup(
  input: string,
  context?: string | null
): Promise<LookupOutcome> {
  // v0.11：前端 in-flight 去重——同一「词 + 原文」在请求未返回前只发一次
  // （双击收词、React 重复挂载、批量里出现重复词都只会打一次接口）
  const dedupeKey = `${input}\u0000${context?.trim() ?? ""}`;
  const inflight = inflightLookups.get(dedupeKey);
  if (inflight) return inflight;
  const task = requestLookupOnce(input, context).finally(() => {
    inflightLookups.delete(dedupeKey);
  });
  inflightLookups.set(dedupeKey, task);
  return task;
}

const inflightLookups = new Map<string, Promise<LookupOutcome>>();

async function requestLookupOnce(
  input: string,
  context?: string | null
): Promise<LookupOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch("/api/lookup-word", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // v0.11：带上收词原文，服务端据此生成语境精析
      body: JSON.stringify(
        context && context.trim() ? { input, context: context.trim() } : { input }
      ),
      signal: controller.signal,
    });

    if (!response.ok) {
      const fallback = `AI 补全失败（HTTP ${response.status}），${KEEP_INBOX_HINT}`;
      return { ok: false, error: await readApiError(response, fallback) };
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return {
        ok: false,
        error: `AI 返回内容无法解析，${KEEP_INBOX_HINT}`,
      };
    }

    const parsed = lookupWordSchema.safeParse(json);
    if (!parsed.success) {
      return {
        ok: false,
        error: `AI 返回的数据格式异常，${KEEP_INBOX_HINT}`,
      };
    }
    return { ok: true, data: parsed.data };
  } catch (error) {
    // AbortController 的中断在浏览器里是 DOMException（不一定是 Error 实例），只认 name
    const aborted =
      typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "AbortError";
    return {
      ok: false,
      error: aborted
        ? `AI 补全超时（30 秒），${KEEP_INBOX_HINT}`
        : `网络连接失败，${KEEP_INBOX_HINT}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function isDuplicateError(error: unknown): boolean {
  return error instanceof Error && error.message === "DUPLICATE";
}

/** 失败时更新 status/attempts/lastError；更新本身失败也不掩盖原始错误 */
async function markCaptureFailed(
  item: CaptureItem,
  error: string
): Promise<CaptureItem> {
  const message =
    error.length > 200 ? `${error.slice(0, 200)}…` : error;
  try {
    return await storage.updateCaptureItem(item.id, {
      status: "failed",
      attempts: item.attempts + 1,
      lastError: message,
      wordId: null,
    });
  } catch {
    return {
      ...item,
      status: "failed",
      attempts: item.attempts + 1,
      lastError: message,
      updatedAt: new Date().toISOString(),
    };
  }
}

function buildWordEntry(
  item: CaptureItem,
  data: LookupWordResult
): WordEntry {
  const now = new Date().toISOString();
  const normalized =
    normalizeWord(data.normalized_word || data.word || item.normalizedWord) ||
    item.normalizedWord;
  return {
    id: generateId(),
    word: data.word.trim() || item.text,
    normalizedWord: normalized,
    partOfSpeech: data.part_of_speech ?? null,
    phoneticUs: data.phonetic_us ?? null,
    phoneticUk: data.phonetic_uk ?? null,
    phoneticSource: "ai",
    meaningCn: data.meaning_cn,
    meaningEn: data.meaning_en ?? null,
    exampleEn: data.example_en ?? null,
    exampleCn: data.example_cn ?? null,
    collocations: data.collocations ?? [],
    memoryTip: data.memory_tip ?? null,
    tags: [],
    // 收词来源与语境原样带上，供复习时回忆
    sourceUrl: item.sourceUrl ?? null,
    contextExcerpt: item.contextExcerpt ?? null,
    uncertain: data.uncertain ?? false,
    definitionSource: "deepseek",
    audioSource: "browser_tts",
    reviewStage: 0,
    nextReviewAt: now,
    lastReviewedAt: null,
    correctCount: 0,
    wrongCount: 0,
    createdAt: now,
    updatedAt: now,
    // v0.3：examples/wordFamily/phrases/synonyms/antonyms + 旧字段派生
    ...lookupResultToEnrichmentFields(data),
  };
}

type SaveWordOutcome =
  | { ok: true; word: WordEntry }
  | { ok: false; message: string };

/** 入库；DUPLICATE 视为已有词条（并发/重试场景），返回已有词 */
async function saveWordWithDuplicateFallback(
  word: WordEntry
): Promise<SaveWordOutcome> {
  try {
    await storage.addWord(word);
    return { ok: true, word };
  } catch (error) {
    if (!isDuplicateError(error)) {
      return {
        ok: false,
        message: "本地词库写入失败，已保留在收词箱，请重试",
      };
    }
    const existing = await storage.getWordByNormalizedWord(word.normalizedWord);
    if (existing) return { ok: true, word: existing };
    return {
      ok: false,
      message: "词库中已存在该词条，但读取失败，已保留在收词箱",
    };
  }
}

/** 词典命中：立即建词条（enrichmentStatus=pending），例句稍后由 AI 补 */
export interface DictionaryWordExtras {
  sourceUrl?: string | null;
  contextExcerpt?: string | null;
  /** 归一化兜底（词典未给出 normalizedWord 时用） */
  normalizedFallback?: string;
}

/**
 * 用词典条目构造 WordEntry（供收词箱、添加页共用）。
 * 不写库、不调 AI；调用方负责 addWord 与后续补全。
 */
export function buildDictionaryWordEntry(
  entry: DictEntry,
  extras: DictionaryWordExtras = {}
): WordEntry {
  const now = new Date().toISOString();
  const fields = dictEntryToWordFields(entry);
  return {
    id: generateId(),
    word: fields.word,
    normalizedWord:
      fields.normalizedWord || extras.normalizedFallback || normalizeWord(entry.word),
    partOfSpeech: fields.partOfSpeech,
    phoneticUs: fields.phoneticUs,
    phoneticUk: fields.phoneticUk,
    phoneticSource: fields.phoneticSource,
    meaningCn: fields.meaningCn,
    meaningEn: fields.meaningEn,
    exampleEn: null,
    exampleCn: null,
    // 词典词条不预填 v0.3/v0.8/v0.9 增强内容（AI 补全后写入）
    examples: null,
    wordFamily: null,
    phrases: null,
    synonyms: null,
    antonyms: null,
    etymology: null,
    meaningCnExtra: null,
    contextAnalysis: null,
    synonymNotes: null,
    enrichmentVersion: null,
    collocations: [],
    collocationItems: null,
    memoryTip: null,
    tags: [],
    sourceUrl: extras.sourceUrl ?? null,
    contextExcerpt: extras.contextExcerpt ?? null,
    uncertain: false,
    definitionSource: fields.definitionSource,
    audioSource: "browser_tts",
    lexical: fields.lexical,
    enrichmentStatus: "pending",
    reviewStage: 0,
    nextReviewAt: now,
    lastReviewedAt: null,
    correctCount: 0,
    wrongCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function buildDictionaryWord(item: CaptureItem, entry: DictEntry): WordEntry {
  return buildDictionaryWordEntry(entry, {
    sourceUrl: item.sourceUrl ?? null,
    contextExcerpt: item.contextExcerpt ?? null,
    normalizedFallback: item.normalizedWord,
  });
}

/** 词典词条是否还需要 AI 补例句/记忆法（AI 全量词条视为已补齐） */
function needsAiEnrichment(word: WordEntry): boolean {
  if (word.definitionSource !== "dictionary") return false;
  if (word.enrichmentStatus === "ready" && word.exampleEn?.trim()) return false;
  return true;
}

function mergeEnrichmentFields(
  word: WordEntry,
  data: EnrichWordResponse
): Partial<WordEntry> {
  // 搭配去重/去空/限长：服务端已清洗一次，这里兜底防止异常响应污染词条
  const collocations = Array.from(
    new Set(
      (data.collocations ?? [])
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 64)
    )
  ).slice(0, 6);

  // v0.3/v0.8：多例句/词族/短语/同反义词/词源（空值不覆盖已有值）
  const enrichment = lookupResultToEnrichmentFields(data);

  // v0.10：AI 音标只补空缺，绝不覆盖已有词典音标
  const originalPhoneticUs =
    typeof word.phoneticUs === "string" ? word.phoneticUs.trim() : "";
  const originalPhoneticUk =
    typeof word.phoneticUk === "string" ? word.phoneticUk.trim() : "";
  const hasOriginalPhonetic = Boolean(originalPhoneticUs || originalPhoneticUk);
  const aiPhoneticUs = cleanPhoneticField(data.phonetic_us);
  const aiPhoneticUk = cleanPhoneticField(data.phonetic_uk);

  const phoneticPatch: Partial<WordEntry> = {};
  if (!originalPhoneticUs && aiPhoneticUs) {
    phoneticPatch.phoneticUs = aiPhoneticUs;
  }
  if (!originalPhoneticUk && aiPhoneticUk) {
    phoneticPatch.phoneticUk = aiPhoneticUk;
  }
  // 两个音标原本都为空且 AI 补入 → 标记来源为 ai；已有任一音标则保持原 source
  if (!hasOriginalPhonetic && (aiPhoneticUs || aiPhoneticUk)) {
    phoneticPatch.phoneticSource = "ai";
  }

  return {
    ...enrichment,
    ...phoneticPatch,
    exampleEn: enrichment.exampleEn ?? word.exampleEn ?? null,
    exampleCn: enrichment.exampleCn ?? word.exampleCn ?? null,
    examples: enrichment.examples ?? word.examples ?? undefined,
    wordFamily: enrichment.wordFamily ?? word.wordFamily ?? undefined,
    phrases: enrichment.phrases ?? word.phrases ?? undefined,
    synonyms: enrichment.synonyms ?? word.synonyms ?? undefined,
    antonyms: enrichment.antonyms ?? word.antonyms ?? undefined,
    etymology: enrichment.etymology ?? word.etymology ?? null,
    meaningCnExtra: enrichment.meaningCnExtra ?? word.meaningCnExtra ?? undefined,
    contextAnalysis: enrichment.contextAnalysis ?? word.contextAnalysis ?? undefined,
    synonymNotes: enrichment.synonymNotes ?? word.synonymNotes ?? undefined,
    collocationItems: enrichment.collocationItems ?? word.collocationItems ?? undefined,
    meaningEn: data.meaning_en ?? word.meaningEn ?? null,
    memoryTip: data.memory_tip ?? null,
    collocations,
    uncertain: data.uncertain ?? word.uncertain,
    enrichmentStatus: "ready",
  };
}

/** 补全失败：只标记 enrichmentStatus=failed，词条与词典释义保留 */
async function markEnrichmentFailed(word: WordEntry): Promise<WordEntry> {
  try {
    await storage.updateWord(word.id, { enrichmentStatus: "failed" });
  } catch {
    // 词条可能已被删除；不掩盖原始错误
  }
  return { ...word, enrichmentStatus: "failed" };
}

type EnrichOutcome =
  | { ok: true; data: EnrichWordResponse }
  | { ok: false; error: string };

async function requestEnrichWord(word: WordEntry): Promise<EnrichOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ENRICH_TIMEOUT_MS);
  try {
    const response = await fetch("/api/enrich-word", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        word: word.word,
        meaningCn: word.meaningCn,
        ...(word.phoneticUs ? { phonetic: word.phoneticUs } : {}),
        ...(word.partOfSpeech ? { partOfSpeech: word.partOfSpeech } : {}),
        // v0.11：收词原文 → 语境精析
        ...(word.contextExcerpt ? { context: word.contextExcerpt } : {}),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const fallback = `例句补全失败（HTTP ${response.status}），请稍后重试`;
      return {
        ok: false,
        error: await readApiError(response, fallback, ENRICH_ERROR_MESSAGES),
      };
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return {
        ok: false,
        error: "AI 返回内容无法解析，请稍后重试",
      };
    }

    const parsed = enrichWordResponseSchema.safeParse(json);
    if (!parsed.success) {
      return {
        ok: false,
        error: "AI 返回内容不完整，请稍后重试",
      };
    }
    // 至少要有 1 条例句（新字段或旧字段），否则视为无效补全
    const hasExample =
      parsed.data.example_en.trim().length > 0 ||
      parsed.data.examples.some((item) => item.en.trim().length > 0);
    if (!hasExample) {
      return {
        ok: false,
        error: "AI 返回内容不完整，请稍后重试",
      };
    }
    return { ok: true, data: parsed.data };
  } catch (error) {
    const aborted =
      typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "AbortError";
    return {
      ok: false,
      error: aborted
        ? "例句补全超时（30 秒），请稍后重试"
        : "网络连接失败，请检查网络后重试",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 给已入库的词条补例句/记忆法（词典命中后调用，也可由词条详情页「重试补全」调用）。
 * 只合并学习材料字段，不改词典释义；音标只补空缺（v0.10），绝不覆盖已有词典音标。
 * 失败时词条标记 enrichmentStatus=failed。
 */
export async function enrichWordWithAi(
  wordId: string
): Promise<EnrichWordResult> {
  const word = await storage.getWordById(wordId);
  if (!word) throw new Error("NOT_FOUND");

  if (!isOnline()) {
    return { ok: false, word, error: ENRICH_OFFLINE_MESSAGE };
  }

  const outcome = await requestEnrichWord(word);
  if (!outcome.ok) {
    const failed = await markEnrichmentFailed(word);
    return { ok: false, word: failed, error: outcome.error };
  }

  const patch = mergeEnrichmentFields(word, outcome.data);
  try {
    await storage.updateWord(wordId, patch);
    const updated = await storage.getWordById(wordId);
    return { ok: true, word: updated ?? { ...word, ...patch } };
  } catch {
    const message = "本地词库更新失败，请稍后重试";
    const failed = await markEnrichmentFailed(word);
    return { ok: false, word: failed, error: message };
  }
}

async function enrichCaptureItemFromDictionary(
  item: CaptureItem,
  entry: DictEntry
): Promise<CaptureEnrichResult> {
  const dictWord = buildDictionaryWord(item, entry);
  const saved = await saveWordWithDuplicateFallback(dictWord);
  if (!saved.ok) {
    const failedItem = await markCaptureFailed(item, saved.message);
    return {
      ok: false,
      item: failedItem,
      error: saved.message,
      source: "dictionary",
    };
  }

  // 词条已落库：删除收词项；删除失败时词条保留，提示用户手动清理
  try {
    await storage.deleteCaptureItem(item.id);
  } catch {
    return {
      ok: false,
      item,
      error: "词条已生成，但收词项删除失败，请到收词箱手动删除",
      source: "dictionary",
      enriched: false,
    };
  }

  let finalWord = saved.word;
  let enriched = !needsAiEnrichment(finalWord);
  let enrichError: string | undefined;

  if (!enriched) {
    if (!isOnline()) {
      // 词典命中已入库；AI 补全等联网后再做（词条页可重试）
      enrichError = ENRICH_OFFLINE_MESSAGE;
    } else {
      try {
        const result = await enrichWordWithAi(finalWord.id);
        finalWord = result.word;
        enriched = result.ok;
        if (!result.ok) enrichError = result.error;
      } catch (error) {
        enriched = false;
        enrichError =
          error instanceof Error && error.message === "NOT_FOUND"
            ? "词条已入库，但补全时找不到词条"
            : "例句补全失败，请稍后重试";
      }
    }
  }

  return {
    ok: true,
    item: { ...item, wordId: finalWord.id },
    word: finalWord,
    source: "dictionary",
    enriched,
    ...(enrichError ? { enrichError } : {}),
  };
}

async function enrichCaptureItemWithAi(
  item: CaptureItem
): Promise<CaptureEnrichResult> {
  const lookup = await requestLookup(item.text, item.contextExcerpt);
  if (!lookup.ok) {
    const failedItem = await markCaptureFailed(item, lookup.error);
    return {
      ok: false,
      item: failedItem,
      error: lookup.error,
      source: "ai",
      enriched: false,
    };
  }

  const word = buildWordEntry(item, lookup.data);
  const saved = await saveWordWithDuplicateFallback(word);
  if (!saved.ok) {
    const failedItem = await markCaptureFailed(item, saved.message);
    return {
      ok: false,
      item: failedItem,
      error: saved.message,
      source: "ai",
      enriched: false,
    };
  }

  // 词条已落库：删除收词项；删除失败时词条保留，提示用户手动清理
  try {
    await storage.deleteCaptureItem(item.id);
  } catch {
    return {
      ok: false,
      item,
      error: "词条已生成，但收词项删除失败，请到收词箱手动删除",
      source: "ai",
      enriched: true,
    };
  }

  return {
    ok: true,
    item: { ...item, wordId: saved.word.id },
    word: saved.word,
    source: "ai",
    enriched: true,
  };
}

export async function enrichCaptureItem(
  id: string
): Promise<CaptureEnrichResult> {
  const item = await storage.getCaptureItemById(id);
  if (!item) throw new Error("NOT_FOUND");

  // 1) 词典优先：命中立即入库（即使离线，只要词典块已缓存/被 SW 缓存也能命中）
  try {
    const entry = await lookupDict(item.text);
    if (entry) return await enrichCaptureItemFromDictionary(item, entry);
  } catch {
    // lookupDict 本身不抛；这里只兜底防御，失败则继续走 AI
  }

  // 2) 词典未命中：离线保留 pending，联网走 AI 全量生成
  if (!isOnline()) {
    return { ok: false, item, error: OFFLINE_MESSAGE };
  }
  return enrichCaptureItemWithAi(item);
}

export async function retryCaptureItem(
  id: string
): Promise<CaptureEnrichResult> {
  const item = await storage.getCaptureItemById(id);
  if (!item) throw new Error("NOT_FOUND");

  if (!isOnline()) {
    return { ok: false, item, error: OFFLINE_MESSAGE };
  }

  // 先回到 pending（清掉上次错误），再走统一补全流程；attempts 累计保留
  await storage.updateCaptureItem(id, { status: "pending", lastError: null });
  return enrichCaptureItem(id);
}

export async function processCaptureQueue(
  limit = 5
): Promise<{ created: number; failed: number; remaining: number }> {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 5;

  if (!isOnline()) {
    return { created: 0, failed: 0, remaining: await countPendingCaptures() };
  }
  if (max === 0) {
    return { created: 0, failed: 0, remaining: await countPendingCaptures() };
  }

  const items = await storage.getCaptureItems();
  const pending = items
    .filter((item) => item.status === "pending")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, max);

  let created = 0;
  let failed = 0;
  for (const item of pending) {
    if (!isOnline()) break;
    try {
      const result = await enrichCaptureItem(item.id);
      if (result.ok) {
        created += 1;
      } else if (result.error === OFFLINE_MESSAGE) {
        break;
      } else {
        failed += 1;
      }
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") continue;
      failed += 1;
    }
  }

  return {
    created,
    failed,
    remaining: await countPendingCaptures(),
  };
}

export async function countPendingCaptures(): Promise<number> {
  return storage.countCaptureItems("pending");
}
