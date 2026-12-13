/**
 * AI 周报故事缓存（**仅客户端**，localStorage）。
 *
 * 只保留最近一份：按「词集合签名」命中则直接复用，避免每周重复调 AI。
 * 读取时对数据结构做校验，坏数据当作没有缓存（并顺手清掉）。
 */

/** localStorage 键（只保留一份） */
const CACHE_KEY = "ai-vocab-weekly-story";

export interface WeeklyStoryCache {
  weekLabel: string;
  signature: string;
  story: string;
  translation: string;
  wordsUsed: string[];
  generatedAt: string;
}

function normalizeForHash(word: string): string {
  return word.trim().toLowerCase();
}

/**
 * 词集合的稳定哈希：去重 + 小写 + 排序后做 FNV-1a。
 * 同一批词不论顺序/大小写都得到同一签名；不依赖 crypto，SSR/浏览器结果一致。
 */
export function weeklyStorySignature(words: { word: string }[]): string {
  if (!Array.isArray(words)) return "w0-0-0";
  const unique = Array.from(
    new Set(
      words
        .map((item) =>
          typeof item?.word === "string" ? normalizeForHash(item.word) : ""
        )
        .filter((item) => item.length > 0)
    )
  ).sort();

  const payload = unique.join("\n");
  if (payload.length === 0) return "w0-0-0";
  let hash = 2166136261;
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= payload.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const digest = (hash >>> 0).toString(36);
  return `w${unique.length}-${digest}-${payload.length}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidIso(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !Number.isNaN(new Date(value).getTime())
  );
}

function clearCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // 隐私模式等不可用场景忽略
  }
}

/**
 * 读取缓存；signature 不匹配（或数据损坏/旧格式）返回 null。
 * 注意：调用方还应校验 cache.weekLabel，保证"按周 + 词签名"命中。
 */
export function readWeeklyStoryCache(
  signature: string
): WeeklyStoryCache | null {
  if (typeof window === "undefined" || !signature) return null;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(CACHE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearCache();
    return null;
  }
  if (!isRecord(parsed)) {
    clearCache();
    return null;
  }

  const {
    weekLabel,
    signature: cachedSignature,
    story,
    translation,
    wordsUsed,
    generatedAt,
  } = parsed;
  if (
    typeof weekLabel !== "string" ||
    typeof cachedSignature !== "string" ||
    cachedSignature !== signature ||
    typeof story !== "string" ||
    story.trim().length === 0 ||
    typeof translation !== "string" ||
    !Array.isArray(wordsUsed) ||
    !wordsUsed.every((item) => typeof item === "string") ||
    !isValidIso(generatedAt)
  ) {
    // 旧版本/损坏数据：清掉，避免每次读取都命中坏缓存
    clearCache();
    return null;
  }

  return {
    weekLabel,
    signature: cachedSignature,
    story,
    translation,
    wordsUsed: wordsUsed.filter((item) => item.trim().length > 0),
    generatedAt,
  };
}

/** 写入缓存（覆盖旧的一份）；localStorage 不可用时静默失败，不影响生成结果展示 */
export function writeWeeklyStoryCache(cache: WeeklyStoryCache): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // 配额不足/隐私模式：忽略
  }
}
