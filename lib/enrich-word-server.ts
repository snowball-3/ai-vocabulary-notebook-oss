import { z } from "zod";
import type { PhraseItem } from "@/lib/types";

/**
 * AI 例句/记忆法补全（**仅服务端**；v0.3）。
 *
 * 词典事实（单词/中文释义/词性/音标）是权威：本模块只补充学习材料，
 * 不允许改写词义。v0.3 新增：多例句 / 派生词族 / 常见短语 / 同反义词；
 * 同时继续返回旧字段 example_en / example_cn（由第一条 example 派生）。
 *
 * 注意：本文件需要被 `node scripts/test-enrich-v2.mjs` 直接 import，
 * 因此只允许 import zod / type-only 别名，不引入 "@/lib/utils" 等运行时别名。
 */

export const MAX_WORD_LENGTH = 64;
export const MAX_MEANING_LENGTH = 500;
export const MAX_PHONETIC_LENGTH = 64;
export const MAX_POS_LENGTH = 32;
/** v0.11：收词原文（语境精析依赖它；没有就不生成语境相关内容） */
export const MAX_CONTEXT_LENGTH = 400;

const REQUEST_TIMEOUT_MS = 30_000;

/** v0.3/v0.8 增强内容清洗上限（与 lib/schema.ts 的 ENRICH_LIMITS 保持一致） */
const LIMITS = {
  examples: 3,
  exampleEn: 600,
  exampleCn: 600,
  wordFamily: 5,
  familyWord: 64,
  familyPos: 32,
  familyMeaning: 200,
  phrases: 4,
  phraseEn: 120,
  phraseCn: 200,
  synonyms: 3,
  antonyms: 3,
  synonym: 64,
  collocations: 6,
  collocation: 64,
  /** v0.11：常见搭配双语版（条数 / cn 长度） */
  collocationItems: 4,
  collocationCn: 120,
  meaningEn: 600,
  memoryTip: 300,
  /** v0.8：词根/词源提示（中文；v0.11 放宽到 ≤300 字） */
  etymology: 300,
  /** v0.9：AI 补充中文义项（条数 / 每条长度） */
  meaningCnExtra: 4,
  meaningCnExtraLength: 120,
  /** v0.11：例句场景标签 */
  sceneTag: 24,
  /** v0.11：语境精析 */
  semanticLock: 240,
  tone: 120,
  replacements: 3,
  replacement: 64,
  /** v0.11：同义词微观辨析 */
  synonymNotes: 4,
  synonymNote: 200,
} as const;

export type EnrichWordErrorCode =
  | "INVALID_INPUT"
  | "MISSING_API_KEY"
  | "DEEPSEEK_TIMEOUT"
  | "DEEPSEEK_ERROR"
  | "JSON_PARSE_ERROR"
  | "SCHEMA_VALIDATION_ERROR";

export class EnrichWordError extends Error {
  readonly code: EnrichWordErrorCode;

  constructor(code: EnrichWordErrorCode, message: string) {
    super(message);
    this.name = "EnrichWordError";
    this.code = code;
  }
}

export interface EnrichWordInput {
  word: string;
  meaningCn: string;
  phonetic?: string;
  partOfSpeech?: string;
  /** v0.11：收词时保存的原文（可选；有它才会生成语境精析） */
  context?: string;
}

/** v0.11：例句（wire 契约：与 lookup 一致，例句内部用 snake_case） */
export interface EnrichExampleResult {
  en: string;
  cn: string | null;
  scene_tag: string | null;
}

/** v0.11：语境精析（snake_case，与 AI 输出一致） */
export interface EnrichContextAnalysisResult {
  semantic_lock: string;
  tone: string | null;
  contextual_synonyms: string[];
}

/** v0.11：同义词微观辨析 */
export interface EnrichSynonymNoteResult {
  target: string;
  note: string;
}

/** API 返回的词族项（snake_case，与 AI 输出一致） */
export interface EnrichWordFamilyItem {
  word: string;
  pos: string | null;
  meaning_cn: string | null;
}

export interface EnrichWordResult {
  /** 旧字段（v0.2 兼容）：examples[0] 派生 */
  example_en: string;
  example_cn: string;
  /** v0.3：多例句（至少 1 条） */
  examples: EnrichExampleResult[];
  /** v0.3：派生词族（空数组时不返回该字段） */
  word_family?: EnrichWordFamilyItem[];
  /** v0.3：常见短语 */
  phrases?: PhraseItem[];
  /** v0.3：同义词/反义词 */
  synonyms?: string[];
  antonyms?: string[];
  meaning_en: string | null;
  memory_tip: string | null;
  /** v0.8：中文词根/词缀/词源提示（≤120 字；没有把握时为 null） */
  etymology: string | null;
  /** v0.9：AI 补充的常见中文义项（不含词典释义本身；无补充时不返回该字段） */
  meaning_cn_extra?: string[];
  /** v0.10：AI 补充的 IPA（仅当请求未提供音标时生成；不带斜杠，无/不确定为 null） */
  phonetic_us: string | null;
  phonetic_uk: string | null;
  collocations: string[];
  /** v0.11：常见搭配双语版（旧字段 collocations 仍是纯英文，保留兼容） */
  collocation_items?: PhraseItem[];
  /** v0.11：语境精析（请求未带原文时为 null） */
  context_analysis: EnrichContextAnalysisResult | null;
  /** v0.11：同义词微观辨析（没有把握时为空数组） */
  synonym_notes: EnrichSynonymNoteResult[];
  uncertain: boolean;
}

export interface ParsedEnrichWordRequest {
  word: string;
  meaningCn: string;
  phonetic: string;
  partOfSpeech: string;
  context: string;
}

export type ParseEnrichWordRequestResult =
  | { ok: true; value: ParsedEnrichWordRequest }
  | { ok: false; message: string };

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function optionalText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const cleaned = collapseWhitespace(value);
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/** 本地实现（避免运行时路径别名，保证 Node 直接可测；逻辑与 lib/utils 一致） */
function stripMarkdownFences(text: string): string {
  return text
    .replace(/^```(?:json)?\s*/m, "")
    .replace(/\s*```\s*$/m, "")
    .trim();
}

/** 校验并清洗请求体（route 与 generateWordEnrichment 共用） */
export function parseEnrichWordRequest(
  raw: unknown
): ParseEnrichWordRequestResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }
  const record = raw as Record<string, unknown>;

  const word = typeof record.word === "string" ? collapseWhitespace(record.word) : "";
  if (!word || word.length > MAX_WORD_LENGTH) {
    return { ok: false, message: `word 长度需为 1–${MAX_WORD_LENGTH} 字符` };
  }
  const meaningCn =
    typeof record.meaningCn === "string" ? collapseWhitespace(record.meaningCn) : "";
  if (!meaningCn || meaningCn.length > MAX_MEANING_LENGTH) {
    return {
      ok: false,
      message: `meaningCn 长度需为 1–${MAX_MEANING_LENGTH} 字符`,
    };
  }
  if (
    record.phonetic !== undefined &&
    record.phonetic !== null &&
    typeof record.phonetic !== "string"
  ) {
    return { ok: false, message: "phonetic 必须是字符串" };
  }
  if (
    record.partOfSpeech !== undefined &&
    record.partOfSpeech !== null &&
    typeof record.partOfSpeech !== "string"
  ) {
    return { ok: false, message: "partOfSpeech 必须是字符串" };
  }
  if (
    record.context !== undefined &&
    record.context !== null &&
    typeof record.context !== "string"
  ) {
    return { ok: false, message: "context 必须是字符串" };
  }

  return {
    ok: true,
    value: {
      word,
      meaningCn,
      phonetic: optionalText(record.phonetic, MAX_PHONETIC_LENGTH),
      partOfSpeech: optionalText(record.partOfSpeech, MAX_POS_LENGTH),
      context: optionalText(record.context, MAX_CONTEXT_LENGTH),
    },
  };
}

const SYSTEM_PROMPT = `你是一位英语学习助教。用户会给出一个单词及其词典事实（中文释义、词性、音标）。词典事实是权威的，你不得改写、否定或扩展词义；你只负责补充学习材料，并返回严格 json（不要 Markdown、不要解释文本）。

要求：
1. examples：2–3 条自然、简单、适合中级英语学习者的英文例句（每句不超过 30 个单词），必须使用该单词或其合理词形变化；每条给出中文翻译 cn，并给一个 2–8 字的场景标签 scene_tag（**必填**，不能留空；如「科技产品说明」「日常对话」「健康科普」）。
2. example_en / example_cn：旧字段必须保留，取 examples 第一条的英文与中文。
3. word_family：2–4 个**真实存在**的派生词（如 -ly 副词 / -ness 名词 / -ful 形容词），每个给出 word、词性 pos 与简短中文释义 meaning_cn；不存在的派生词不要写。
4. phrases：2–3 个常见短语/固定搭配，给出英文 en 与中文 cn。
5. synonyms / antonyms：各 2–4 个英文单词（不要中文、不要解释）。
6. meaning_en：简洁的英文释义（短语或一句话），必须与给定中文释义一致，不要编造新义项。
7. memory_tip：一句简短的中文记忆提示。
8. etymology：用 2–3 句中文给出词根/词缀拆解 + 记忆锚点（80–300 字，不要只写一句）；不要写成直接释义；不确定或没有把握时给空字符串，不要编造。
9. meaning_cn_extra：结合词典中文释义，补充 0–4 条**与词典义不重复**的常见中文义项（不要罕见义、不要编造），每条格式为 "词性. 中文释义"（如 "v. 放弃；抛弃"），每条不超过 120 字；若词典释义已经完整，返回空数组；不得改写/覆盖词典释义。
10. phonetic_us / phonetic_uk：**仅当用户未提供音标时**，给出标准美式/英式 IPA（不带斜杠，不超过 64 字符）；不确定给空字符串，不要编造；若用户已提供音标，这两个字段必须返回空字符串，不得覆盖词典音标。
11. collocation_items：2–4 个常见搭配，每条给英文 en 与中文 cn；同时把这些英文原样抄进旧字段 collocations（纯英文字符串数组，供旧客户端用）。
12. uncertain：如果给定释义/词性与该词明显不符，设为 true；否则 false。
13. context_analysis：当用户提供「所在原文」时，给出该词在此语境下的判断——semantic_lock（词性与精确含义，不超过 60 字）、tone（情感色彩/语域/正式度，不超过 40 字）、contextual_synonyms（1–2 个可替换且不改变语义的英文单词）；没有提供原文时必须返回 null，不要凭常识编造语境。
14. synonym_notes：2–3 条同义词辨析，每条给 target（英文同义词）与 note（与该词在语境/强度/语域/搭配上的差别，不超过 80 字）；不要复述中文释义，没有把握时给空数组。

必须返回如下 json 结构：
{
  "example_en": "",
  "example_cn": "",
  "examples": [{ "en": "", "cn": "", "scene_tag": "日常对话" }],
  "word_family": [{ "word": "", "pos": "", "meaning_cn": "" }],
  "phrases": [{ "en": "", "cn": "" }],
  "synonyms": [],
  "antonyms": [],
  "context_analysis": { "semantic_lock": "", "tone": "", "contextual_synonyms": [] },
  "synonym_notes": [{ "target": "", "note": "" }],
  "meaning_cn_extra": [],
  "meaning_en": "",
  "memory_tip": "",
  "etymology": "",
  "phonetic_us": "",
  "phonetic_uk": "",
  "collocation_items": [{ "en": "", "cn": "" }],
  "collocations": [],
  "uncertain": false
}`;

function buildUserPrompt(input: ParsedEnrichWordRequest): string {
  const lines = [`单词：${input.word}`, `词典释义：${input.meaningCn}`];
  if (input.partOfSpeech) lines.push(`词性：${input.partOfSpeech}`);
  if (input.phonetic) {
    lines.push(`音标：/${input.phonetic}/`);
  } else {
    lines.push(
      "用户未提供音标：请补充标准美式/英式 IPA（phonetic_us / phonetic_uk，不带斜杠，不超过 64 字符）；不确定给空字符串，不要编造。"
    );
  }
  if (input.context) {
    lines.push(
      "",
      "所在原文（只用于判断该词在此语境下的词性与含义，不要把原文翻译或摘抄进释义）：",
      input.context
    );
  }
  lines.push(
    "",
    "请补充多条例句（含中文翻译与场景标签）、派生词族、常见短语、同反义词与同义辨析、补充义项、英文释义、记忆提示、词源提示与搭配；有原文时再给出语境精析。返回严格 json。"
  );
  return lines.join("\n");
}

/** 宽容校验模型输出：字段缺失/类型错误都不让整条失败（清洗阶段会丢弃坏项） */
const modelOutputSchema = z.object({
  example_en: z.string().nullish().catch(null),
  example_cn: z.string().nullish().catch(null),
  examples: z.array(z.unknown()).nullish().catch(null),
  word_family: z.array(z.unknown()).nullish().catch(null),
  phrases: z.array(z.unknown()).nullish().catch(null),
  synonyms: z.array(z.unknown()).nullish().catch(null),
  antonyms: z.array(z.unknown()).nullish().catch(null),
  meaning_en: z.string().nullish().catch(null),
  memory_tip: z.string().nullish().catch(null),
  etymology: z.string().nullish().catch(null),
  meaning_cn_extra: z.array(z.unknown()).nullish().catch(null),
  phonetic_us: z.string().nullish().catch(null),
  phonetic_uk: z.string().nullish().catch(null),
  collocations: z.array(z.unknown()).catch([]),
  // v0.11：常见搭配双语版
  collocation_items: z.array(z.unknown()).nullish().catch(null),
  // v0.11：语境精析 / 同义辨析（宽容解析，清洗阶段决定是否保留）
  context_analysis: z.unknown().nullish().catch(null),
  synonym_notes: z.array(z.unknown()).nullish().catch(null),
  uncertain: z.boolean().catch(false),
});

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = collapseWhitespace(value);
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/** v0.10：清洗 AI IPA（去两端斜杠/方括号/空白，≤64；空/非字符串 → null） */
function cleanPhonetic(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const stripped = collapseWhitespace(value)
    .replace(/^[\s/\[\]]+/, "")
    .replace(/[\s/\[\]]+$/, "");
  const cleaned = collapseWhitespace(stripped);
  if (!cleaned) return null;
  return cleaned.length > MAX_PHONETIC_LENGTH
    ? cleaned.slice(0, MAX_PHONETIC_LENGTH)
    : cleaned;
}

// ── v0.9：AI 补充中文义项（与词典释义去重） ──

/** 去掉词性前缀（"v. 放弃" → "放弃"），用于和词典义比较 */
function meaningBody(text: string): string {
  return text.replace(/^[A-Za-z]+\.\s*/, "").trim() || text;
}

/** 比较用归一化：小写 + 去掉空格/标点（保留中英文数字） */
function normalizeMeaningText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

/** 词典释义按分号/逗号拆成义项片段并归一化 */
function splitDictionaryMeaning(meaningCn: string): string[] {
  return meaningCn
    .split(/[；;，,、/|]+/)
    .map((part) => normalizeMeaningText(meaningBody(collapseWhitespace(part))))
    .filter((part) => part.length > 0);
}

/** 与词典义高度重复：完全相同，或任一方包含另一方（长度 ≥2 时） */
function isDictionaryDuplicate(
  item: string,
  dictionaryParts: string[]
): boolean {
  const normalized = normalizeMeaningText(meaningBody(item));
  if (!normalized) return false;
  for (const part of dictionaryParts) {
    if (!part) continue;
    if (normalized === part) return true;
    if (normalized.length >= 2 && part.includes(normalized)) return true;
    if (part.length >= 2 && normalized.includes(part)) return true;
  }
  return false;
}

/**
 * 清洗 AI 补充义项：只留字符串、trim、截断 120、忽略大小写去重、
 * 丢弃与词典释义重复的项，最多 4 条。
 */
function normalizeMeaningCnExtra(raw: unknown, meaningCn: string): string[] {
  if (!Array.isArray(raw)) return [];
  const dictionaryParts = splitDictionaryMeaning(
    typeof meaningCn === "string" ? meaningCn : ""
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    let text = collapseWhitespace(item);
    if (!text) continue;
    if (text.length > LIMITS.meaningCnExtraLength) {
      text = text.slice(0, LIMITS.meaningCnExtraLength);
    }
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    if (isDictionaryDuplicate(text, dictionaryParts)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= LIMITS.meaningCnExtra) break;
  }
  return out;
}

function normalizeExamples(raw: unknown): EnrichExampleResult[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: EnrichExampleResult[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const en = cleanText(record.en, LIMITS.exampleEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      en,
      cn: cleanText(record.cn, LIMITS.exampleCn),
      scene_tag: cleanText(record.scene_tag, LIMITS.sceneTag),
    });
    if (out.length >= LIMITS.examples) break;
  }
  return out;
}

function normalizeWordFamily(raw: unknown): EnrichWordFamilyItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: EnrichWordFamilyItem[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const word = cleanText(record.word, LIMITS.familyWord);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      word,
      pos: cleanText(record.pos, LIMITS.familyPos),
      meaning_cn: cleanText(record.meaning_cn, LIMITS.familyMeaning),
    });
    if (out.length >= LIMITS.wordFamily) break;
  }
  return out;
}

function normalizePhrases(raw: unknown): PhraseItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PhraseItem[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const en = cleanText(record.en, LIMITS.phraseEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanText(record.cn, LIMITS.phraseCn) });
    if (out.length >= LIMITS.phrases) break;
  }
  return out;
}

function normalizeStringList(
  raw: unknown,
  maxItems: number,
  maxLength: number
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const value = cleanText(item, maxLength);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

/** v0.11：常见搭配双语版（去空/去重/上限） */
function normalizeCollocationItems(raw: unknown): PhraseItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PhraseItem[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const en = cleanText(record.en, LIMITS.collocation);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanText(record.cn, LIMITS.collocationCn) });
    if (out.length >= LIMITS.collocationItems) break;
  }
  return out;
}

function normalizeCollocations(raw: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const value = collapseWhitespace(item);
    // 与旧版行为一致：过长/空搭配直接丢弃（不截断）
    if (!value || value.length > LIMITS.collocation) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= LIMITS.collocations) break;
  }
  return out;
}

/** v0.11：语境精析（没有原文或模型返回 null 时不生成） */
function normalizeContextAnalysis(raw: unknown): EnrichContextAnalysisResult | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const semanticLock = cleanText(record.semantic_lock, LIMITS.semanticLock);
  const tone = cleanText(record.tone, LIMITS.tone);
  const replacements =
    normalizeStringList(
      record.contextual_synonyms,
      LIMITS.replacements,
      LIMITS.replacement
    ) ?? [];
  if (!semanticLock && !tone && replacements.length === 0) return null;
  return {
    semantic_lock: semanticLock ?? "",
    tone,
    contextual_synonyms: replacements,
  };
}

/** v0.11：同义词微观辨析（去空/去重/上限） */
function normalizeSynonymNotes(raw: unknown): EnrichSynonymNoteResult[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: EnrichSynonymNoteResult[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const target = cleanText(record.target, LIMITS.synonym);
    const note = cleanText(record.note, LIMITS.synonymNote);
    if (!target || !note) continue;
    const key = target.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ target, note });
    if (out.length >= LIMITS.synonymNotes) break;
  }
  return out;
}

/** v0.10：解析选项（allowPhonetic 默认 true，兼容旧测试/调用；请求已带音标时传 false） */
export interface ParseEnrichmentOptions {
  allowPhonetic?: boolean;
}

/**
 * 解析/清洗模型输出（纯函数，供测试与 requestEnrichmentOnce 共用）。
 * @param raw 模型返回的 JSON
 * @param meaningCn 词典中文释义（用于过滤「与词典义重复」的补充义项；缺省不过滤）
 * @param options allowPhonetic=false 时忽略并丢弃模型音标（请求已有词典音标）
 * @returns null = 连一条例句都没有（调用方按 SCHEMA_VALIDATION_ERROR 处理）
 */
export function parseEnrichmentResponse(
  raw: unknown,
  meaningCn = "",
  options: ParseEnrichmentOptions = {}
): EnrichWordResult | null {
  const validated = modelOutputSchema.safeParse(raw);
  if (!validated.success) return null;
  const data = validated.data;

  const legacyExampleEn = cleanText(data.example_en, LIMITS.exampleEn);
  const legacyExampleCn = cleanText(data.example_cn, LIMITS.exampleCn);

  const examples = normalizeExamples(data.examples);
  if (examples.length === 0 && legacyExampleEn) {
    examples.push({ en: legacyExampleEn, cn: legacyExampleCn, scene_tag: null });
  }
  if (examples.length === 0) return null;

  const exampleEn = legacyExampleEn ?? examples[0].en;
  const exampleCn = legacyExampleCn ?? examples[0].cn ?? "";

  const wordFamily = normalizeWordFamily(data.word_family);
  const collocationItems = normalizeCollocationItems(data.collocation_items);
  const phrases = normalizePhrases(data.phrases);
  const synonyms = normalizeStringList(
    data.synonyms,
    LIMITS.synonyms,
    LIMITS.synonym
  );
  const antonyms = normalizeStringList(
    data.antonyms,
    LIMITS.antonyms,
    LIMITS.synonym
  );
  // v0.9：补充义项（与词典义重复的丢弃；空数组不返回该字段）
  const meaningCnExtra = normalizeMeaningCnExtra(data.meaning_cn_extra, meaningCn);
  // v0.10：仅请求未提供音标时才接受 AI 补的音标（绝不覆盖词典音标）
  const allowPhonetic = options.allowPhonetic !== false;
  const phoneticUs = allowPhonetic ? cleanPhonetic(data.phonetic_us) : null;
  const phoneticUk = allowPhonetic ? cleanPhonetic(data.phonetic_uk) : null;

  return {
    example_en: exampleEn,
    example_cn: exampleCn,
    examples,
    ...(wordFamily.length > 0 ? { word_family: wordFamily } : {}),
    ...(phrases.length > 0 ? { phrases } : {}),
    ...(synonyms ? { synonyms } : {}),
    ...(antonyms ? { antonyms } : {}),
    ...(meaningCnExtra.length > 0 ? { meaning_cn_extra: meaningCnExtra } : {}),
    meaning_en: cleanText(data.meaning_en, LIMITS.meaningEn),
    memory_tip: cleanText(data.memory_tip, LIMITS.memoryTip),
    etymology: cleanText(data.etymology, LIMITS.etymology),
    phonetic_us: phoneticUs,
    phonetic_uk: phoneticUk,
    collocations: normalizeCollocations(data.collocations),
    ...(collocationItems.length > 0 ? { collocation_items: collocationItems } : {}),
    context_analysis: normalizeContextAnalysis(data.context_analysis),
    synonym_notes: normalizeSynonymNotes(data.synonym_notes),
    uncertain: data.uncertain,
  };
}

type ChatCompletionResponse = {
  choices?: Array<{ message?: { content?: unknown } }>;
};

/** 调一次 DeepSeek；解析/校验失败抛可识别 code，由上层决定是否重试 */
async function requestEnrichmentOnce(
  input: ParsedEnrichWordRequest
): Promise<EnrichWordResult> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  const baseUrl = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
  const model = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";

  if (!apiKey) {
    throw new EnrichWordError("MISSING_API_KEY", "Missing API key");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: buildUserPrompt(input) },
        ],
        response_format: { type: "json_object" },
        // v0.3：词族/短语/多例句需要更多输出空间；仍限制上限防异常放大
        // v0.11：语境精析/同义辨析/场景标签加长了输出，1500 容易截断成非法 json
        max_tokens: 2000,
      }),
      signal: controller.signal,
    });
  } catch (error: unknown) {
    const aborted =
      typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "AbortError";
    if (aborted) {
      throw new EnrichWordError("DEEPSEEK_TIMEOUT", "DeepSeek timeout");
    }
    throw new EnrichWordError("DEEPSEEK_ERROR", "DeepSeek request failed");
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    // 上游细节只记内部 message，route 会替换成统一中文提示
    throw new EnrichWordError("DEEPSEEK_ERROR", `DeepSeek error: ${response.status}`);
  }

  let payload: ChatCompletionResponse;
  try {
    payload = (await response.json()) as ChatCompletionResponse;
  } catch {
    throw new EnrichWordError("DEEPSEEK_ERROR", "DeepSeek response is not JSON");
  }

  const raw = payload.choices?.[0]?.message?.content;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new EnrichWordError("JSON_PARSE_ERROR", "Empty model output");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripMarkdownFences(raw));
  } catch {
    throw new EnrichWordError("JSON_PARSE_ERROR", "JSON parse failed");
  }

  const normalized = parseEnrichmentResponse(parsed, input.meaningCn, {
    // 请求已带词典音标时不允许 AI 生成音标
    allowPhonetic: !input.phonetic,
  });
  if (!normalized) {
    throw new EnrichWordError("SCHEMA_VALIDATION_ERROR", "Schema validation failed");
  }
  return normalized;
}

/**
 * 生成学习材料补充（多例句/词族/短语/同反义词/记忆法/搭配/英文释义）。
 * 解析/校验失败重试一次（与 lookup-word 一致）；超时/鉴权不重试。
 */
export async function generateWordEnrichment(
  input: EnrichWordInput
): Promise<EnrichWordResult> {
  const parsed = parseEnrichWordRequest(input);
  if (!parsed.ok) {
    throw new EnrichWordError("INVALID_INPUT", parsed.message);
  }

  try {
    return await requestEnrichmentOnce(parsed.value);
  } catch (firstError: unknown) {
    const code =
      firstError instanceof EnrichWordError ? firstError.code : undefined;
    if (code === "JSON_PARSE_ERROR" || code === "SCHEMA_VALIDATION_ERROR") {
      return await requestEnrichmentOnce(parsed.value);
    }
    throw firstError;
  }
}
