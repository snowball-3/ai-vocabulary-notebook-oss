/**
 * 文章阅读器解析（纯函数，不碰 DOM；供 v0.6 阅读模式使用）。
 *
 * - 段落：按换行/空行切分（每行一段，空行不产生空段）
 * - 句子：按 . ! ? … 。！？ 分句，保留标点；不拆 Mr./Dr. 等缩写、不拆 3.14 小数、
 *   不拆 U.S./e.g. 这类首字母缩略
 * - Token：英文单词（允许内部 ' 或 -，如 don't / mother-in-law）单独成词；
 *   其余空格/标点按连续段原样保留；词 token 带 normalized 小写形式
 * - 输入截断到 50,000 字符；全程单遍线性扫描（正则全局 exec，无回溯爆炸/O(n²)）
 *
 * 注意：本文件需要被 `node scripts/test-reader-export.mjs` 直接 import，
 * 因此不 import 任何运行时别名；normalized 与 lib/utils 的 normalizeWord 等价
 * （trim + 小写），额外把弯引号统一为 ASCII 撇号，便于查词。
 */

export interface ReaderToken {
  text: string;
  word: boolean;
  /** 仅 word=true 时存在；小写归一化，用于查词/高亮 */
  normalized?: string;
}

export interface ReaderSentence {
  /** 稳定 id（段落/句子序号，供 TTS 高亮定位） */
  id: string;
  /** 句子原文（保留标点，已 trim） */
  plain: string;
  tokens: ReaderToken[];
}

export interface ReaderParagraph {
  sentences: ReaderSentence[];
}

/** 输入长度上限：50k 字符（防止超长粘贴卡死 UI） */
export const MAX_ARTICLE_LENGTH = 50_000;

/** 不可拆分的常见缩写（比较时已小写） */
const ABBREVIATIONS = new Set<string>([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "prof",
  "sir",
  "madam",
  "st",
  "jr",
  "sr",
  "vs",
  "etc",
  "eg",
  "ie",
  "am",
  "pm",
  "no",
  "nos",
  "fig",
  "figs",
  "al",
  "inc",
  "ltd",
  "co",
  "corp",
  "dept",
  "est",
  "approx",
  "min",
  "max",
  "cf",
  "ca",
  "vol",
  "vols",
  "ch",
  "pp",
  "ed",
  "eds",
  "gen",
  "rev",
  "hon",
  "pres",
  "gov",
  "sen",
  "rep",
  "capt",
  "col",
  "lt",
  "cmdr",
  "sgt",
  "maj",
  "adm",
  "supt",
  "det",
  "univ",
  "assn",
  "ave",
  "blvd",
  "rd",
  "mt",
  "ft",
]);

const SENTENCE_TERMINATORS = new Set<string>([
  ".",
  "!",
  "?",
  "…",
  "。",
  "！",
  "？",
]);

const CLOSING_CHARS = new Set<string>([
  '"',
  "'",
  "”",
  "’",
  ")",
  "]",
  "}",
  "»",
  "」",
  "』",
  "》",
  "〉",
]);

const WORD_PATTERN = /[A-Za-z]+(?:['’\u02bc\-][A-Za-z]+)*/g;

function isAsciiLetterCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** 与 lib/utils 的 normalizeWord 等价（trim + 小写），并把弯撇号统一为 ' */
function normalizeToken(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\u2019\u02bc]/g, "'");
}

function tokenizeSentence(sentence: string): ReaderToken[] {
  const tokens: ReaderToken[] = [];
  const pattern = new RegExp(WORD_PATTERN.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(sentence)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: sentence.slice(lastIndex, match.index), word: false });
    }
    tokens.push({
      text: match[0],
      word: true,
      normalized: normalizeToken(match[0]),
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < sentence.length) {
    tokens.push({ text: sentence.slice(lastIndex), word: false });
  }
  return tokens;
}

/**
 * 判断当前位置的 "."（可能连续多个）是否真的是句末。
 * - 3.14：前后都是数字 → 不是
 * - Mr. / etc.：词在缩写表 → 不是
 * - U.S. / e.g. / a.m.：至少两段「字母.」→ 不是
 * - 后面紧贴字母（U.S、e.g 未完结）→ 不是
 */
function isDotBoundary(text: string, dotStart: number, dotEnd: number): boolean {
  const prevCode = dotStart > 0 ? text.charCodeAt(dotStart - 1) : -1;
  const nextCode = dotEnd < text.length ? text.charCodeAt(dotEnd) : -1;

  if (isDigitCode(prevCode) && isDigitCode(nextCode)) return false;
  if (isAsciiLetterCode(nextCode)) return false;

  let wordStart = dotStart;
  while (wordStart > 0 && isAsciiLetterCode(text.charCodeAt(wordStart - 1))) {
    wordStart -= 1;
  }
  const word = text.slice(wordStart, dotStart).toLowerCase();
  if (word && ABBREVIATIONS.has(word)) return false;

  // 首字母缩略/多段缩写：结尾至少出现两段「字母.」（如 U.S. / e.g. / a.m.）
  const suffix = text.slice(Math.max(0, dotEnd - 24), dotEnd);
  if (/(?:^|[^A-Za-z])(?:[A-Za-z]\.){2,}$/.test(suffix)) return false;

  return true;
}

function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  const length = text.length;
  let start = 0;
  let index = 0;

  while (index < length) {
    const char = text.charAt(index);
    if (!SENTENCE_TERMINATORS.has(char)) {
      index += 1;
      continue;
    }

    // 连续的结束符作为一个整体（"..." / "??!" / "……"）
    let runEnd = index + 1;
    while (runEnd < length && SENTENCE_TERMINATORS.has(text.charAt(runEnd))) {
      runEnd += 1;
    }

    let boundary = true;
    if (char === ".") {
      boundary = isDotBoundary(text, index, runEnd);
    }
    if (!boundary) {
      index = runEnd;
      continue;
    }

    // 句末紧跟的收尾引号/括号归入本句
    let end = runEnd;
    while (end < length && CLOSING_CHARS.has(text.charAt(end))) {
      end += 1;
    }

    const piece = text.slice(start, end).trim();
    if (piece) sentences.push(piece);
    start = end;
    index = end;
  }

  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

/**
 * 解析文章：段落 → 句子 → token。
 * 空文本/纯空白返回 []；输入超过 50k 字符只处理前 50k。
 */
export function parseArticle(text: string): ReaderParagraph[] {
  if (typeof text !== "string") return [];

  const limited =
    text.length > MAX_ARTICLE_LENGTH ? text.slice(0, MAX_ARTICLE_LENGTH) : text;
  const normalized = limited.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return [];

  const paragraphs: ReaderParagraph[] = [];
  // 空行/单换行都作为段落分隔（硬换行的文章也能按视觉行阅读）
  const blocks = normalized.split(/\n+/);

  for (const block of blocks) {
    const paragraphText = block.trim();
    if (!paragraphText) continue;
    const sentenceTexts = splitSentences(paragraphText);
    if (sentenceTexts.length === 0) continue;

    const paragraphIndex = paragraphs.length + 1;
    const sentences: ReaderSentence[] = sentenceTexts.map(
      (plain, sentenceIndex) => ({
        id: `p${paragraphIndex}-s${sentenceIndex + 1}`,
        plain,
        tokens: tokenizeSentence(plain),
      })
    );
    paragraphs.push({ sentences });
  }

  return paragraphs;
}
