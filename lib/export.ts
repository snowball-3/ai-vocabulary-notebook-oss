import type { WordEntry } from "@/lib/types";

/**
 * 词库导出（纯函数，不碰 DOM / 不依赖 Next）。
 *
 * - buildWordsCsv：RFC4180 CSV（CRLF 行尾；BOM 由调用方加）
 * - buildAnkiTsv：Anki 文本导入（tab 分隔、HTML 开启、Front/Back/Tags 三列）
 * - buildWordsMarkdown：Markdown（Obsidian / 笔记库，每词一节、字段带粗体标签）
 * - exportFileName：本地日期文件名
 *
 * 注意：本文件需要被 `node scripts/test-reader-export.mjs` 直接 import，
 * 因此只允许 type-only 的路径别名依赖。
 */

/** CSV 表头（列顺序冻结） */
const CSV_COLUMNS = [
  "word",
  "meaningCn",
  "partOfSpeech",
  "phoneticUs",
  "tags",
  "exampleEn",
  "exampleCn",
  "wordFamily",
  "phrases",
] as const;

const CSV_LINE_ENDING = "\r\n";

/** RFC4180：含逗号/引号/换行的字段用双引号包裹，内部引号双写 */
function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function textOf(value: string | null | undefined): string {
  return typeof value === "string" ? value : "";
}

/** 旧字段优先，其次 v0.3 examples[0]（导出给外部工具时保证例句不丢） */
function primaryExample(word: WordEntry): { en: string; cn: string } {
  const legacyEn = textOf(word.exampleEn);
  const legacyCn = textOf(word.exampleCn);
  const first = word.examples?.[0];
  return {
    en: legacyEn || textOf(first?.en),
    cn: legacyCn || textOf(first?.cn),
  };
}

/** wordFamily 文本格式：`word(pos)=中文`，分号分隔 */
function formatWordFamily(word: WordEntry): string {
  const items = word.wordFamily ?? [];
  const parts: string[] = [];
  for (const item of items) {
    const name = textOf(item.word).trim();
    if (!name) continue;
    const pos = textOf(item.pos).trim();
    const meaning = textOf(item.meaningCn).trim();
    parts.push(`${name}${pos ? `(${pos})` : ""}=${meaning}`);
  }
  return parts.join(";");
}

/** phrases 文本格式：`en=cn`，分号分隔 */
function formatPhrases(word: WordEntry): string {
  const items = word.phrases ?? [];
  const parts: string[] = [];
  for (const item of items) {
    const en = textOf(item.en).trim();
    if (!en) continue;
    parts.push(`${en}=${textOf(item.cn).trim()}`);
  }
  return parts.join(";");
}

/**
 * 词库 → CSV 文本（含表头，行尾 CRLF，无 BOM）。
 * 空词库返回「仅表头 + 行尾」。
 */
export function buildWordsCsv(words: WordEntry[]): string {
  const lines: string[] = [CSV_COLUMNS.join(",")];
  for (const word of words) {
    const example = primaryExample(word);
    const row = [
      textOf(word.word),
      textOf(word.meaningCn),
      textOf(word.partOfSpeech),
      textOf(word.phoneticUs),
      (word.tags ?? []).join(";"),
      example.en,
      example.cn,
      formatWordFamily(word),
      formatPhrases(word),
    ];
    lines.push(row.map(escapeCsvField).join(","));
  }
  return lines.join(CSV_LINE_ENDING) + CSV_LINE_ENDING;
}

// ─────────────────────────────────────────────────────────────
// Anki 文本导入（3 列：Front / Back / Tags）
// ─────────────────────────────────────────────────────────────

/**
 * 注：任务描述里的 "`#tags column:5`" 与「每行 Front/Back/Tags 三列」矛盾；
 * 这里按三列实现，tags 是第 3 列（Anki 才能正确解析）。
 */
const ANKI_DIRECTIVES = [
  "#separator:tab",
  "#html:true",
  "#tags column:3",
] as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 文本 → HTML 安全文本；换行转 <br>，tab 转空格（避免串列） */
function htmlText(value: string | null | undefined): string {
  const text = textOf(value)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ");
  if (!text) return "";
  return escapeHtml(text).replace(/\n/g, "<br>");
}

/** Anki 标签：空格分隔；内部空白替换为下划线，去重（大小写不敏感） */
function formatAnkiTags(word: WordEntry): string {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of word.tags ?? []) {
    const tag = raw.trim().replace(/\s+/g, "_");
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags.join(" ");
}

function buildAnkiFront(word: WordEntry): string {
  const parts: string[] = [];
  const name = textOf(word.word).trim();
  if (name) parts.push(`<b>${htmlText(name)}</b>`);
  const phonetic = textOf(word.phoneticUs).trim();
  if (phonetic) parts.push(`/${htmlText(phonetic)}/`);
  const pos = textOf(word.partOfSpeech).trim();
  if (pos) parts.push(`<i>${htmlText(pos)}</i>`);
  return parts.join("<br>");
}

function buildAnkiBack(word: WordEntry): string {
  const lines: string[] = [];

  const meaningCn = htmlText(word.meaningCn);
  if (meaningCn) lines.push(meaningCn);

  const meaningEn = htmlText(word.meaningEn);
  if (meaningEn) lines.push(meaningEn);

  // 例句：优先 v0.3 examples；否则回退旧字段
  const examples =
    Array.isArray(word.examples) && word.examples.length > 0
      ? word.examples.filter((item) => textOf(item.en).trim().length > 0)
      : [];
  if (examples.length > 0) {
    for (const example of examples) {
      lines.push(htmlText(example.en));
      const cn = htmlText(example.cn);
      if (cn) lines.push(cn);
    }
  } else {
    const example = primaryExample(word);
    if (example.en) lines.push(htmlText(example.en));
    if (example.cn) lines.push(htmlText(example.cn));
  }

  const wordFamily = word.wordFamily ?? [];
  if (wordFamily.length > 0) {
    const familyLines: string[] = [];
    for (const item of wordFamily) {
      const name = textOf(item.word).trim();
      if (!name) continue;
      const pos = textOf(item.pos).trim();
      const meaning = textOf(item.meaningCn).trim();
      familyLines.push(
        `<b>${htmlText(name)}</b>${pos ? ` (${htmlText(pos)})` : ""}${
          meaning ? ` ${htmlText(meaning)}` : ""
        }`
      );
    }
    if (familyLines.length > 0) {
      lines.push(`<b>词族</b>`);
      lines.push(...familyLines);
    }
  }

  const phrases = word.phrases ?? [];
  if (phrases.length > 0) {
    const phraseLines: string[] = [];
    for (const phrase of phrases) {
      const en = textOf(phrase.en).trim();
      if (!en) continue;
      const cn = textOf(phrase.cn).trim();
      phraseLines.push(`${htmlText(en)}${cn ? ` — ${htmlText(cn)}` : ""}`);
    }
    if (phraseLines.length > 0) {
      lines.push(`<b>短语</b>`);
      lines.push(...phraseLines);
    }
  }

  return lines.join("<br>");
}

/**
 * 词库 → Anki 文本导入（tab 分隔、HTML 开启、3 列 Front/Back/Tags，无 BOM）。
 * 空词库返回仅 directives。
 */
export function buildAnkiTsv(words: WordEntry[]): string {
  const lines: string[] = [...ANKI_DIRECTIVES];
  for (const word of words) {
    const front = buildAnkiFront(word);
    const back = buildAnkiBack(word);
    const tags = formatAnkiTags(word);
    lines.push(`${front}\t${back}\t${tags}`);
  }
  return lines.join("\n") + "\n";
}

// ─────────────────────────────────────────────────────────────
// 文件名（本地日期，不依赖 DOM）
// ─────────────────────────────────────────────────────────────

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 词库 → Markdown（Obsidian / 笔记库友好）。v0.11
 *
 * - 每个词一个 `## 词条` 小节，字段全部用 `- **标签**：值` 的扁平列表；
 * - 缺字段整行不输出，不写占位；
 * - 例句/同义辨析用二级列表；场景标签以 📌 附在例句行尾；
 * - 值内的换行/多余空白折叠成单空格，避免破坏 Markdown 结构。
 */
export function buildWordsMarkdown(words: WordEntry[], now: Date = new Date()): string {
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const lines: string[] = [`# 词汇手册 · ${date}`, "", `共 ${words.length} 个词条。`, ""];

  for (const word of words) {
    const head = mdInline(word.word);
    if (!head) continue;
    lines.push(`## ${head}`, "");

    const phonetic = [
      word.phoneticUk ? `英 /${mdInline(word.phoneticUk)}/` : "",
      word.phoneticUs ? `美 /${mdInline(word.phoneticUs)}/` : "",
    ]
      .filter(Boolean)
      .join(" ｜ ");
    if (phonetic) lines.push(`- **音标**：${phonetic}`);
    if (textOf(word.partOfSpeech).trim()) {
      lines.push(`- **词性**：${mdInline(word.partOfSpeech)}`);
    }
    const meaningGroups = meaningGroupsForExport(word.meaningCn);
    if (meaningGroups.length > 0) {
      if (distinctPositionsForExport(meaningGroups) > 1) {
        // 多词性：每组一行，保留词性前缀（避免「主要的 adj. 占主导地位的」串行）
        lines.push(`- **释义**：${mdInline(formatGroupForExport(meaningGroups[0]))}`);
        for (const group of meaningGroups.slice(1)) {
          lines.push(`  - ${mdInline(formatGroupForExport(group))}`);
        }
      } else {
        lines.push(
          `- **释义**：${mdInline(
            meaningGroups.flatMap((group) => group.senses).join("；")
          )}`
        );
      }
    }
    if (textOf(word.meaningEn).trim()) {
      lines.push(`- **英文释义**：${mdInline(word.meaningEn)}`);
    }

    // 语境精析（有原文才有）
    if (word.contextAnalysis) {
      const { semanticLock, tone, replacements } = word.contextAnalysis;
      if (mdInline(semanticLock)) lines.push(`- **当前语义**：${mdInline(semanticLock)}`);
      if (mdInline(tone)) lines.push(`- **语境色调**：${mdInline(tone)}`);
      if ((replacements ?? []).length > 0) {
        lines.push(`- **原句平替词**：${replacements.map((item) => mdInline(item)).join("、")}`);
      }
    }

    const examples = (word.examples ?? []).filter((item) => item && textOf(item.en).trim());
    // 旧词条只有 exampleEn/exampleCn 时也要导出例句
    if (examples.length === 0 && textOf(word.exampleEn).trim()) {
      examples.push({ en: textOf(word.exampleEn), cn: textOf(word.exampleCn) || null });
    }
    if (examples.length > 0) {
      lines.push("- **例句**：");
      for (const example of examples) {
        const cn = textOf(example.cn).trim() ? ` — ${mdInline(example.cn)}` : "";
        const tag = textOf(example.sceneTag).trim() ? `（📌 ${mdInline(example.sceneTag)}）` : "";
        lines.push(`  - ${mdInline(example.en)}${cn}${tag}`);
      }
    }

    if ((word.synonymNotes ?? []).length > 0) {
      lines.push("- **同义辨析**：");
      for (const note of word.synonymNotes ?? []) {
        if (!textOf(note.target).trim() || !textOf(note.note).trim()) continue;
        lines.push(`  - ${mdInline(note.target)}：${mdInline(note.note)}`);
      }
    }

    const family = formatWordFamily(word);
    if (family) lines.push(`- **词族**：${family.replace(/;/g, "；").replace(/=/g, " ") }`);
    const phrases = (word.phrases ?? [])
      .filter((item) => textOf(item.en).trim())
      .map((item) => {
        const cn = textOf(item.cn).trim();
        return `${mdInline(item.en)}${cn ? ` → ${mdInline(cn)}` : ""}`;
      });
    if (phrases.length > 0) lines.push(`- **短语**：${phrases.join("；")}`);
    const collocationItems = (word.collocationItems ?? [])
      .filter((item) => textOf(item.en).trim())
      .map((item) => {
        const cn = textOf(item.cn).trim();
        return `${mdInline(item.en)}${cn ? ` → ${mdInline(cn)}` : ""}`;
      });
    const collocations = (word.collocations ?? []).filter((item) => textOf(item).trim());
    if (collocationItems.length > 0) {
      lines.push(`- **常见搭配**：${collocationItems.join("；")}`);
    } else if (collocations.length > 0) {
      lines.push(`- **常见搭配**：${collocations.map((item) => mdInline(item)).join("、")}`);
    }
    const synonyms = (word.synonyms ?? []).filter((item) => textOf(item).trim());
    if (synonyms.length > 0) {
      lines.push(`- **同义词**：${synonyms.map((item) => mdInline(item)).join("、")}`);
    }
    const antonyms = (word.antonyms ?? []).filter((item) => textOf(item).trim());
    if (antonyms.length > 0) {
      lines.push(`- **反义词**：${antonyms.map((item) => mdInline(item)).join("、")}`);
    }
    if (textOf(word.etymology).trim()) {
      lines.push(`- **词根词源**：${mdInline(word.etymology)}`);
    }
    if (textOf(word.memoryTip).trim()) {
      lines.push(`- **记忆提示**：${mdInline(word.memoryTip)}`);
    }
    const tags = (word.tags ?? []).filter((item) => textOf(item).trim());
    if (tags.length > 0) {
      lines.push(`- **标签**：${tags.map((tag) => `#${mdInline(tag)}`).join(" ")}`);
    }
    if (textOf(word.sourceUrl).trim()) {
      lines.push(`- **来源**：${mdInline(word.sourceUrl)}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────
// 释义（meaningCn）格式化
// 注意：本文件要能被 node 直接 import，不能引运行时路径别名，
// 所以这里就地实现一份与 lib/meaning.ts 等价的逻辑（行为由测试锁定）。
// ─────────────────────────────────────────────────────────────

interface ExportMeaningGroup {
  pos: string | null;
  senses: string[];
}

const EXPORT_POS_PREFIX =
  /^(adj|adv|ad|a|n|v|vt|vi|prep|conj|pron|num|art|int|interj|aux|modal|abbr|phr|pl)\.\s*/i;

function meaningGroupsForExport(meaningCn: string | null | undefined): ExportMeaningGroup[] {
  const raw = typeof meaningCn === "string" ? meaningCn : "";
  const groups: ExportMeaningGroup[] = [];
  for (const line of raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const match = line.match(EXPORT_POS_PREFIX);
    const pos = match ? `${match[1]}.` : null;
    const body = match ? line.slice(match[0].length) : line;
    const senses = body
      .split(/[；;]/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (senses.length > 0) groups.push({ pos, senses });
  }
  return groups;
}

function distinctPositionsForExport(groups: ExportMeaningGroup[]): number {
  const positions = new Set<string>();
  for (const group of groups) if (group.pos) positions.add(group.pos);
  return positions.size;
}

function formatGroupForExport(group: ExportMeaningGroup): string {
  return `${group.pos ? `${group.pos} ` : ""}${group.senses.join("；")}`;
}

/** Markdown 单行值：折叠空白 + 转义会被误解析的字符（列表/标题前缀） */
function mdInline(value: string | null | undefined): string {
  const text = textOf(value).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.replace(/^([#>*-]\s)/, "\\$1");
}

/**
 * 导出文件名：csv → `ai-vocab-YYYYMMDD.csv`；anki → `ai-vocab-anki-YYYYMMDD.txt`。
 * 日期取本地时区（与 lib/date.ts 的口径一致，不用 UTC 切片）。
 */
export function exportFileName(
  kind: "csv" | "anki" | "md",
  now: Date = new Date()
): string {
  const date = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  if (kind === "md") return `ai-vocab-${date}.md`;
  return kind === "csv"
    ? `ai-vocab-${date}.csv`
    : `ai-vocab-anki-${date}.txt`;
}
