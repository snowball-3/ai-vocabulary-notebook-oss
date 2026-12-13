import { z } from "zod";

/**
 * v0.3 AI 增强内容上限（schema 归一化 / capture 映射 / backup 清洗共用）。
 * enrich-word-server 里有一份等价常量（该文件需要被 Node 直接测试，不能走路径别名）。
 */
export const ENRICH_LIMITS = {
  /** 多例句 */
  examples: 3,
  exampleEn: 600,
  exampleCn: 600,
  /** 派生词族 */
  wordFamily: 5,
  familyWord: 64,
  familyPos: 32,
  familyMeaning: 200,
  /** 常见短语 */
  phrases: 4,
  phraseEn: 120,
  phraseCn: 200,
  /** 同义/反义词 */
  synonyms: 3,
  antonyms: 3,
  synonym: 64,
  /** v0.8：词根/词源提示（中文；v0.11 放宽到 ≤300 字，容纳词根拆解 + 记忆锚点） */
  etymology: 300,
  /** v0.9：AI 补充中文义项（条数 / 每条长度） */
  meaningCnExtra: 4,
  meaningCnExtraLength: 120,
  /** v0.11：例句场景标签（📌） */
  sceneTag: 24,
  /** v0.11：语境精析（语义锁定 / 语境色调 / 原句平替词） */
  semanticLock: 240,
  tone: 120,
  replacements: 3,
  replacement: 64,
  /** v0.11：同义词微观辨析（条数 / target 长度 / 说明长度） */
  synonymNotes: 4,
  synonymNote: 200,
  /** v0.11：常见搭配双语版（条数 / en 长度 / cn 长度） */
  collocationItems: 4,
  collocation: 64,
  collocationCn: 120,
} as const;

const exampleSentenceSchema = z.object({
  en: z.string().min(1),
  cn: z.string().nullish(),
  // v0.11：📌 场景标签（科技产品说明 / 日常对话 …）
  scene_tag: z.string().nullish(),
});

/** v0.11：语境精析（只有带上下文时模型才会返回） */
const contextAnalysisSchema = z.object({
  semantic_lock: z.string().min(1),
  tone: z.string().nullish(),
  contextual_synonyms: z.array(z.string()).optional().catch(undefined),
});

/** v0.11：同义词微观辨析 */
const synonymNoteSchema = z.object({
  target: z.string().min(1),
  note: z.string().min(1),
});

const wordFamilyItemSchema = z.object({
  word: z.string().min(1),
  pos: z.string().nullish(),
  meaning_cn: z.string().nullish(),
});

const phraseItemSchema = z.object({
  en: z.string().min(1),
  cn: z.string().nullish(),
});

export const lookupWordSchema = z.object({
  word: z.string().min(1),
  normalized_word: z.string().min(1),
  part_of_speech: z.string().nullable().optional(),
  phonetic_us: z.string().nullable().optional(),
  phonetic_uk: z.string().nullable().optional(),
  meaning_cn: z.string().min(1),
  meaning_en: z.string().nullable().optional(),
  example_en: z.string().nullable().optional(),
  example_cn: z.string().nullable().optional(),
  // v0.3：多例句 / 词族 / 短语 / 同反义词（全部可选；旧模型响应缺字段/格式坏时宽容丢弃）
  examples: z.array(exampleSentenceSchema).optional().catch(undefined),
  word_family: z.array(wordFamilyItemSchema).optional().catch(undefined),
  phrases: z.array(phraseItemSchema).optional().catch(undefined),
  synonyms: z.array(z.string()).optional().catch(undefined),
  antonyms: z.array(z.string()).optional().catch(undefined),
  // v0.11：语境精析 / 同义辨析（无上下文或旧服务端时缺省；坏数据宽容丢弃）
  context_analysis: contextAnalysisSchema.nullish().optional().catch(undefined),
  synonym_notes: z.array(synonymNoteSchema).optional().catch(undefined),
  // v0.11：常见搭配双语版（旧字段 collocations 仍是英文字符串数组）
  collocation_items: z.array(phraseItemSchema).optional().catch(undefined),
  // v0.8：中文词根/词缀/词源提示（可选；空/不确定为 null/空字符串）
  etymology: z.string().nullable().optional().catch(undefined),
  collocations: z.array(z.string()).default([]),
  memory_tip: z.string().nullable().optional(),
  uncertain: z.boolean().default(false),
});

export type LookupWordResult = z.infer<typeof lookupWordSchema>;

// ─────────────────────────────────────────────────────────────
// 归一化（纯函数；deepseek 响应后、客户端映射前共用；可被 Node 直接测试）
// ─────────────────────────────────────────────────────────────

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function cleanStringList(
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

function normalizeExamples(
  raw: unknown
): Array<{ en: string; cn: string | null; scene_tag: string | null }> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Array<{ en: string; cn: string | null; scene_tag: string | null }> = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const en = cleanText(record.en, ENRICH_LIMITS.exampleEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      en,
      cn: cleanText(record.cn, ENRICH_LIMITS.exampleCn),
      scene_tag: cleanText(record.scene_tag, ENRICH_LIMITS.sceneTag),
    });
    if (out.length >= ENRICH_LIMITS.examples) break;
  }
  return out;
}

function normalizeWordFamily(
  raw: unknown
): Array<{ word: string; pos: string | null; meaning_cn: string | null }> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Array<{ word: string; pos: string | null; meaning_cn: string | null }> = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const word = cleanText(record.word, ENRICH_LIMITS.familyWord);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      word,
      pos: cleanText(record.pos, ENRICH_LIMITS.familyPos),
      meaning_cn: cleanText(record.meaning_cn, ENRICH_LIMITS.familyMeaning),
    });
    if (out.length >= ENRICH_LIMITS.wordFamily) break;
  }
  return out;
}

function normalizePhrases(raw: unknown): Array<{ en: string; cn: string | null }> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Array<{ en: string; cn: string | null }> = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const en = cleanText(record.en, ENRICH_LIMITS.phraseEn);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanText(record.cn, ENRICH_LIMITS.phraseCn) });
    if (out.length >= ENRICH_LIMITS.phrases) break;
  }
  return out;
}

/**
 * 归一化 lookup-word 的 AI 结果：
 * - 新字段 trim/去重/截断/上限；空数组置 undefined（JSON 序列化时自然省略）；
 * - 旧字段 example_en/example_cn 与新 examples 双向补齐，保证旧客户端/同步兼容。
 */
/** v0.11：语境精析（trim + 截断；全空 → undefined，不写库） */
function normalizeContextAnalysis(
  raw: LookupWordResult["context_analysis"]
): LookupWordResult["context_analysis"] {
  if (!raw) return undefined;
  const semanticLock = cleanText(raw.semantic_lock, ENRICH_LIMITS.semanticLock);
  const tone = cleanText(raw.tone, ENRICH_LIMITS.tone);
  const replacements =
    cleanStringList(
      raw.contextual_synonyms,
      ENRICH_LIMITS.replacements,
      ENRICH_LIMITS.replacement
    ) ?? [];
  if (!semanticLock && !tone && replacements.length === 0) return undefined;
  return {
    semantic_lock: semanticLock ?? "",
    tone,
    contextual_synonyms: replacements,
  };
}

/** v0.11：同义辨析（去空/去重/上限；空 → undefined） */
function normalizeSynonymNotes(
  raw: LookupWordResult["synonym_notes"]
): LookupWordResult["synonym_notes"] {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: NonNullable<LookupWordResult["synonym_notes"]> = [];
  for (const item of raw) {
    const target = cleanText(item?.target, ENRICH_LIMITS.synonym);
    const note = cleanText(item?.note, ENRICH_LIMITS.synonymNote);
    if (!target || !note) continue;
    const key = target.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ target, note });
    if (out.length >= ENRICH_LIMITS.synonymNotes) break;
  }
  return out.length > 0 ? out : undefined;
}

/** v0.11：常见搭配双语版（去空/去重/上限；空 → undefined） */
function normalizeCollocationItems(
  raw: LookupWordResult["collocation_items"]
): LookupWordResult["collocation_items"] {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: NonNullable<LookupWordResult["collocation_items"]> = [];
  for (const item of raw) {
    const en = cleanText(item?.en, ENRICH_LIMITS.collocation);
    if (!en) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ en, cn: cleanText(item?.cn, ENRICH_LIMITS.collocationCn) });
    if (out.length >= ENRICH_LIMITS.collocationItems) break;
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeLookupWordResult(
  result: LookupWordResult
): LookupWordResult {
  const examples = normalizeExamples(result.examples);
  const legacyExampleEn = cleanText(result.example_en, ENRICH_LIMITS.exampleEn);
  const legacyExampleCn = cleanText(result.example_cn, ENRICH_LIMITS.exampleCn);

  if (examples.length === 0 && legacyExampleEn) {
    examples.push({ en: legacyExampleEn, cn: legacyExampleCn, scene_tag: null });
  }

  const exampleEn = legacyExampleEn ?? examples[0]?.en ?? null;
  const exampleCn = legacyExampleCn ?? examples[0]?.cn ?? null;

  const wordFamily = normalizeWordFamily(result.word_family);
  const phrases = normalizePhrases(result.phrases);
  const synonyms = cleanStringList(
    result.synonyms,
    ENRICH_LIMITS.synonyms,
    ENRICH_LIMITS.synonym
  );
  const antonyms = cleanStringList(
    result.antonyms,
    ENRICH_LIMITS.antonyms,
    ENRICH_LIMITS.synonym
  );
  // v0.8：词源提示 trim + 截断；缺失/空/非字符串统一为 null（JSON 中显式 null，便于客户端判断）
  const etymology = cleanText(result.etymology, ENRICH_LIMITS.etymology);

  const contextAnalysis = normalizeContextAnalysis(result.context_analysis);
  const synonymNotes = normalizeSynonymNotes(result.synonym_notes);
  const collocationItems = normalizeCollocationItems(result.collocation_items);

  const normalized: LookupWordResult = {
    ...result,
    example_en: exampleEn,
    example_cn: exampleCn,
    examples: examples.length > 0 ? examples : undefined,
    word_family: wordFamily.length > 0 ? wordFamily : undefined,
    phrases: phrases.length > 0 ? phrases : undefined,
    synonyms,
    antonyms,
    etymology,
    ...(contextAnalysis ? { context_analysis: contextAnalysis } : {}),
    ...(synonymNotes ? { synonym_notes: synonymNotes } : {}),
    ...(collocationItems ? { collocation_items: collocationItems } : {}),
  };
  return normalized;
}
