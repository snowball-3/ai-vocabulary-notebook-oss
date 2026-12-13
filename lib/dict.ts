import type { WordLexical } from "@/lib/types";
import { normalizeWord } from "@/lib/utils";

/**
 * ECDICT 本地词典层（客户端）。
 *
 * 数据格式见 docs/2026-11-07-ECDICT词典层-实现计划.md §1：
 * - `/dict/<letter>.json`：`{ word: [phoneticUs, translation, partOfSpeech, collins, oxford, tags, frq, forms, enDefinition] }`
 * - `/dict/_flex.json`：`{ 变位形式: 词头 }`（只在精确未命中时惰性加载）
 * - `/dict/_meta.json`：构建元信息
 *
 * 约束：任何网络/解析失败都返回 null，不抛错（调用方回退 AI）；
 * 分块按首字母，内存缓存 + inflight 去重，首次查词只拉一个块。
 */

export interface DictForm {
  form: string;
  label: string;
}

export interface DictEntry {
  word: string;
  phoneticUs: string | null;
  translation: string;
  partOfSpeech: string | null;
  collins: number;
  oxford: boolean;
  tags: string[];
  frq: number;
  forms: DictForm[];
  enDefinition: string | null;
}

export interface DictMeta {
  schema: number;
  entryCount: number;
  /** 带音标的词条数（旧构建可能没有该字段） */
  phoneticCount?: number;
  builtAt: string;
  source: string;
  license: string;
  phoneticSource: string;
}

export interface DictWordFields {
  word: string;
  normalizedWord: string;
  partOfSpeech: string | null;
  phoneticUs: string | null;
  phoneticUk: null;
  phoneticSource: "dictionary";
  meaningCn: string;
  meaningEn: string | null;
  lexical: WordLexical;
  definitionSource: "dictionary";
}

const DICT_BASE = "/dict";

/** 只在控制台提示一次，避免用户不知道词典没加载而以为收词"没命中" */
const warnedPaths = new Set<string>();

function warnOnce(path: string, reason: string): void {
  if (warnedPaths.has(path)) return;
  warnedPaths.add(path);
  console.warn(`[dict] 本地词典加载失败（${path}: ${reason}），本次回退 AI 释义`);
}

/** 内存缓存：字母块 / 变形索引 / meta 各只保留一份 inflight Promise */
const chunkCache = new Map<string, Promise<DictChunk | null>>();
let flexCache: Promise<Record<string, string> | null> | null = null;
let metaCache: Promise<DictMeta | null> | null = null;

type DictChunk = Record<string, unknown[]>;

/** ECDICT exchange 前缀 → 中文标签 */
const FORM_LABELS: Record<string, string> = {
  p: "过去式",
  d: "过去分词",
  i: "现在分词",
  "3": "第三人称单数",
  r: "比较级",
  t: "最高级",
  s: "复数",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimToNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 词典键归一化：小写 + trim + 去首尾非字母数字（保留内部空格、' - .）。
 * 例："“Abandon,”" → "abandon"；"don't" / "give-up" / "e.g." 内部符号保留。
 */
export function normalizeDictKey(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[^a-z0-9]+$/, "");
}

/** 归一化键 → 分块文件名（首字母 a-z；数字/符号开头进 _other） */
function chunkNameFor(key: string): string | null {
  if (!key) return null;
  const first = key.charAt(0);
  return /^[a-z]$/.test(first) ? first : "_other";
}

async function fetchJson(path: string): Promise<unknown | null> {
  try {
    const response = await fetch(path);
    if (!response.ok) {
      warnOnce(path, `HTTP ${response.status}`);
      return null;
    }
    return (await response.json()) as unknown;
  } catch (error) {
    // 404 / 网络中断 / JSON 损坏一律当"没有词典数据"
    warnOnce(path, error instanceof Error ? error.message : "network error");
    return null;
  }
}

/** 按字母加载分块；失败不缓存（下次可重试），并发只发一次请求 */
function loadChunk(name: string): Promise<DictChunk | null> {
  const cached = chunkCache.get(name);
  if (cached) return cached;

  const promise = (async (): Promise<DictChunk | null> => {
    const data = await fetchJson(`${DICT_BASE}/${name}.json`);
    if (!isRecord(data)) return null;
    const chunk: DictChunk = {};
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value)) chunk[key] = value;
    }
    return Object.keys(chunk).length > 0 ? chunk : null;
  })();

  const tracked = promise.then((chunk) => {
    if (chunk === null) chunkCache.delete(name);
    return chunk;
  });
  chunkCache.set(name, tracked);
  return tracked;
}

function loadFlex(): Promise<Record<string, string> | null> {
  if (flexCache) return flexCache;

  const promise = (async (): Promise<Record<string, string> | null> => {
    const data = await fetchJson(`${DICT_BASE}/_flex.json`);
    if (!isRecord(data)) return null;
    const map: Record<string, string> = {};
    for (const [rawForm, rawHead] of Object.entries(data)) {
      const form = normalizeDictKey(rawForm);
      const head = typeof rawHead === "string" ? normalizeDictKey(rawHead) : "";
      if (form && head && form !== head) map[form] = head;
    }
    return Object.keys(map).length > 0 ? map : null;
  })();

  const tracked = promise.then((flex) => {
    if (flex === null) flexCache = null;
    return flex;
  });
  flexCache = tracked;
  return tracked;
}

function parseTags(raw: unknown): string[] {
  const list =
    typeof raw === "string"
      ? raw.trim().split(/\s+/)
      : Array.isArray(raw)
        ? raw.filter((item): item is string => typeof item === "string")
        : [];
  const unique = new Set<string>();
  for (const item of list) {
    const tag = item.trim().toLowerCase();
    if (tag) unique.add(tag);
  }
  return Array.from(unique).slice(0, 12);
}

/** ECDICT exchange 原始串 → [{form, label}]，按 label:form 去重 */
function parseForms(raw: string): DictForm[] {
  const forms: DictForm[] = [];
  const seen = new Set<string>();
  for (const part of raw.split("/")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(":");
    const prefix = separator >= 0 ? trimmed.slice(0, separator).trim() : "";
    const form = separator >= 0 ? trimmed.slice(separator + 1).trim() : trimmed;
    if (!form) continue;
    const label = FORM_LABELS[prefix] ?? "词形变化";
    const key = `${label}:${form}`;
    if (seen.has(key)) continue;
    seen.add(key);
    forms.push({ form, label });
  }
  return forms.slice(0, 16);
}

function parseEntry(word: string, raw: unknown[]): DictEntry | null {
  const [
    phoneticUs,
    translation,
    partOfSpeech,
    collins,
    oxford,
    tags,
    frq,
    forms,
    enDefinition,
  ] = raw;

  const translationText = trimToNull(translation);
  if (!translationText) return null; // 没有中文释义的条目不算命中

  return {
    word,
    phoneticUs: trimToNull(phoneticUs),
    translation: translationText,
    partOfSpeech: trimToNull(partOfSpeech),
    collins:
      typeof collins === "number" && Number.isFinite(collins)
        ? Math.min(5, Math.max(0, Math.trunc(collins)))
        : 0,
    oxford: oxford === true,
    tags: parseTags(tags),
    frq:
      typeof frq === "number" && Number.isFinite(frq) && frq > 0
        ? Math.trunc(frq)
        : 0,
    forms: typeof forms === "string" ? parseForms(forms) : [],
    enDefinition: trimToNull(enDefinition),
  };
}

function readEntry(chunk: DictChunk, key: string): DictEntry | null {
  if (!Object.prototype.hasOwnProperty.call(chunk, key)) return null;
  const raw = chunk[key];
  if (!Array.isArray(raw)) return null;
  return parseEntry(key, raw);
}

/**
 * 查词典：精确词头优先；未命中时惰性加载变形索引做归一（abandoned→abandon）。
 * 任何异常都返回 null（调用方回退 AI）。
 *
 * 兜底：ECDICT 里有少量以点结尾的缩写词头（"e.g." / "Mr." / "a.m."），
 * normalizeDictKey 会去掉尾部点；这里额外用「原始小写形式」在同一分块里再精确匹配一次，
 * 只在同一个字母块内尝试，不会多发请求。
 */
export async function lookupDict(raw: string): Promise<DictEntry | null> {
  const key = normalizeDictKey(raw);
  if (!key) return null;

  const chunkName = chunkNameFor(key);
  if (!chunkName) return null;
  const chunk = await loadChunk(chunkName);
  if (chunk) {
    const direct = readEntry(chunk, key);
    if (direct) return direct;

    const rawLower = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (rawLower && rawLower !== key && chunkNameFor(rawLower) === chunkName) {
      const rawMatch = readEntry(chunk, rawLower);
      if (rawMatch) return rawMatch;
    }
  }

  // 精确未命中 → 变形归一（只加载一次 _flex.json）
  const flex = await loadFlex();
  if (!flex) return null;
  const head = flex[key];
  if (!head || head === key) return null;

  const headChunkName = chunkNameFor(head);
  if (!headChunkName) return null;
  const headChunk =
    headChunkName === chunkName && chunk
      ? chunk
      : await loadChunk(headChunkName);
  if (!headChunk) return null;
  return readEntry(headChunk, head);
}

/** 词典构建元信息；缺失/失败返回 null（不抛） */
export async function getDictMeta(): Promise<DictMeta | null> {
  if (metaCache) return metaCache;

  const promise = (async (): Promise<DictMeta | null> => {
    const data = await fetchJson(`${DICT_BASE}/_meta.json`);
    if (!isRecord(data)) return null;
    const schema =
      typeof data.schema === "number" && Number.isFinite(data.schema)
        ? Math.trunc(data.schema)
        : 0;
    if (schema <= 0) return null;
    return {
      schema,
      entryCount:
        typeof data.entryCount === "number" && Number.isFinite(data.entryCount)
          ? Math.trunc(data.entryCount)
          : 0,
      phoneticCount:
        typeof data.phoneticCount === "number" && Number.isFinite(data.phoneticCount)
          ? Math.trunc(data.phoneticCount)
          : undefined,
      builtAt: typeof data.builtAt === "string" ? data.builtAt : "",
      source: typeof data.source === "string" ? data.source : "",
      license: typeof data.license === "string" ? data.license : "",
      phoneticSource:
        typeof data.phoneticSource === "string" ? data.phoneticSource : "",
    };
  })();

  const tracked = promise.then((meta) => {
    if (meta === null) metaCache = null;
    return meta;
  });
  metaCache = tracked;
  return tracked;
}

/**
 * 词典条目 → WordEntry 常用字段（definitionSource/phoneticSource 固定 dictionary）。
 * lexical.forms 存成「过去式: abandoned」这类可展示串（保留中文标签）。
 */
export function dictEntryToWordFields(entry: DictEntry): DictWordFields {
  const lexical: WordLexical = {};
  if (entry.collins > 0) lexical.collins = entry.collins;
  if (entry.oxford) lexical.oxford = true;
  if (entry.tags.length > 0) lexical.tags = [...entry.tags];
  if (entry.frq > 0) lexical.frq = entry.frq;
  if (entry.forms.length > 0) {
    lexical.forms = Array.from(
      new Set(entry.forms.map((form) => `${form.label}: ${form.form}`))
    ).slice(0, 16);
  }

  return {
    word: entry.word,
    normalizedWord: normalizeWord(entry.word),
    partOfSpeech: entry.partOfSpeech,
    phoneticUs: entry.phoneticUs,
    phoneticUk: null,
    phoneticSource: "dictionary",
    meaningCn: entry.translation,
    meaningEn: entry.enDefinition,
    lexical,
    definitionSource: "dictionary",
  };
}
