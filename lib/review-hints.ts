import type { WordEntry } from "@/lib/types";

/**
 * 复习卡「逐级提示」的纯函数：从词条现有数据生成 3 级以内的提示。
 *
 * 原则：
 * - 不直接给出完整单词/中文释义；
 * - 第 1 级是结构提示（词性/首字母/字母数），不需要 AI 也能生成；
 * - 第 2 级优先词根/词源（v3 AI 字段），没有则用 memoryTip；
 * - 第 3 级用词族/短语/例句中文作为语境线索；
 * - 提示只是辅助回忆，不改变复习调度。
 */

export type ReviewHintKind = "structure" | "etymology" | "memory" | "context";

export interface ReviewHint {
  kind: ReviewHintKind;
  label: string;
  text: string;
}

function clean(value: string | null | undefined): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function letterCount(word: string): number {
  return word.replace(/[^A-Za-z]/g, "").length;
}

export interface ReviewHintOptions {
  /** 单词本身已经显示（单词卡模式）时可跳过"首字母/字母数"这类结构提示 */
  includeStructure?: boolean;
}

export function buildReviewHints(
  word: WordEntry,
  options: ReviewHintOptions = {}
): ReviewHint[] {
  const includeStructure = options.includeStructure !== false;
  const rawWord = clean(word.word);
  const hints: ReviewHint[] = [];

  // 1) 结构提示（仅在目标词被遮住/需要拼写回忆时有用）
  if (includeStructure) {
    const letters = letterCount(rawWord);
    const firstLetter = rawWord.match(/[A-Za-z]/)?.[0]?.toLowerCase() ?? "";
    const structureParts: string[] = [];
    if (word.partOfSpeech) structureParts.push(word.partOfSpeech);
    if (firstLetter) structureParts.push(`以 ${firstLetter} 开头`);
    if (letters > 0) structureParts.push(`${letters} 个字母`);
    if (structureParts.length > 0) {
      hints.push({
        kind: "structure",
        label: "结构",
        text: structureParts.join(" · "),
      });
    }
  }

  // 2) 词根/词源，其次记忆提示
  const etymology = clean(word.etymology);
  if (etymology) {
    hints.push({ kind: "etymology", label: "词根/词源", text: etymology });
  } else {
    const memory = clean(word.memoryTip);
    if (memory) {
      hints.push({ kind: "memory", label: "记忆提示", text: memory });
    }
  }

  // 3) 语境：词族 → 短语 → 例句中文
  const family = (word.wordFamily ?? []).find((item) => clean(item?.word));
  if (family) {
    const pos = clean(family.pos);
    const meaning = clean(family.meaningCn);
    hints.push({
      kind: "context",
      label: "词族线索",
      text: `${family.word}${pos ? ` (${pos})` : ""}${meaning ? `：${meaning}` : ""}`,
    });
  } else {
    const phrase = (word.phrases ?? []).find((item) => clean(item?.en));
    if (phrase) {
      const cn = clean(phrase.cn);
      hints.push({
        kind: "context",
        label: "短语线索",
        text: `${phrase.en}${cn ? `：${cn}` : ""}`,
      });
    } else {
      const exampleCn = clean(word.exampleCn);
      if (exampleCn) {
        hints.push({ kind: "context", label: "例句线索", text: exampleCn });
      }
    }
  }

  // 最多 3 级，保证按钮个数可控
  return hints.slice(0, 3);
}
