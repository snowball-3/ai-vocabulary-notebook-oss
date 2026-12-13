import { formatMeaningCn } from "@/lib/meaning";
import type { WordEntry } from "@/lib/types";

/**
 * 错题猜词：4 选 1 的中文释义小游戏。
 *
 * 纯函数、无副作用：不访问 storage / localStorage，随机源可通过 opts.random 注入，
 * 便于测试与复现。**本模块不写复习事件**（猜词不影响真实复习统计）。
 */

export interface QuizQuestion {
  word: WordEntry;
  /** 4 项中文释义（已去重、非空） */
  options: string[];
  /** 正确选项在 options 中的下标（0-3） */
  correctIndex: number;
}

export interface BuildQuizOptions {
  /** 优先出 wrongCount > 0 的词（默认 true） */
  preferWrong?: boolean;
  /** 随机源，默认 Math.random；注入后便于测试 */
  random?: () => number;
}

const OPTIONS_PER_QUESTION = 4;
const DISTRACTOR_COUNT = OPTIONS_PER_QUESTION - 1;

function meaningOf(word: WordEntry): string {
  return formatMeaningCn(word.meaningCn);
}

/** 归一化到 [0, 1)，防御自定义 random 返回 1 / NaN 时越界 */
function nextRandom(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999, Math.max(0, value));
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRandom(random) * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

/** 去重（保留首次出现顺序）且全部非空 */
function uniqueMeanings(words: readonly WordEntry[]): string[] {
  const seen = new Set<string>();
  const meanings: string[] = [];
  for (const word of words) {
    const meaning = meaningOf(word);
    if (!meaning || seen.has(meaning)) continue;
    seen.add(meaning);
    meanings.push(meaning);
  }
  return meanings;
}

/**
 * 选 3 个干扰项：优先同批题目的其他释义，不够再从全库释义补；
 * 排除与正确释义相同的字符串，最终去重。
 */
function pickDistractors(
  correctMeaning: string,
  batchPool: readonly string[],
  globalPool: readonly string[],
  random: () => number
): string[] {
  const distractors: string[] = [];
  for (const meaning of batchPool) {
    if (meaning !== correctMeaning && !distractors.includes(meaning)) {
      distractors.push(meaning);
    }
  }
  if (distractors.length < DISTRACTOR_COUNT) {
    for (const meaning of globalPool) {
      if (meaning !== correctMeaning && !distractors.includes(meaning)) {
        distractors.push(meaning);
      }
    }
  }
  return shuffle(distractors, random).slice(0, DISTRACTOR_COUNT);
}

function buildQuestion(
  word: WordEntry,
  batchPool: readonly string[],
  globalPool: readonly string[],
  random: () => number
): QuizQuestion | null {
  const correctMeaning = meaningOf(word);
  if (!correctMeaning) return null;
  const distractors = pickDistractors(correctMeaning, batchPool, globalPool, random);
  if (distractors.length < DISTRACTOR_COUNT) return null;

  const options = shuffle([correctMeaning, ...distractors], random);
  const correctIndex = options.indexOf(correctMeaning);
  if (correctIndex < 0) return null;
  return { word, options, correctIndex };
}

/**
 * 出一组题：
 * - 优先 wrongCount > 0 且有 meaningCn 的词，不够时用其余有释义的词补；
 * - 同组内单词不重复；
 * - 中文释义不足 4 种（凑不出 4 个不同选项）时返回空数组，由 UI 引导去收词；
 * - 数量不足时返回较少。
 */
export function buildQuiz(
  words: WordEntry[],
  count: number,
  opts: BuildQuizOptions = {}
): QuizQuestion[] {
  const random = opts.random ?? Math.random;
  const preferWrong = opts.preferWrong ?? true;
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (safeCount === 0) return [];

  // 防御重复词条（正常词库 normalizedWord 唯一）
  const seen = new Set<string>();
  const candidates: WordEntry[] = [];
  for (const word of words) {
    if (!meaningOf(word)) continue;
    const key = word.id || word.normalizedWord || word.word;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(word);
  }
  if (candidates.length === 0) return [];

  const globalPool = uniqueMeanings(candidates);
  if (globalPool.length < OPTIONS_PER_QUESTION) return [];

  const shuffled = shuffle(candidates, random);
  let ordered: WordEntry[];
  if (preferWrong) {
    const wrongFirst = shuffled.filter((word) => (word.wrongCount ?? 0) > 0);
    const rest = shuffled.filter((word) => (word.wrongCount ?? 0) <= 0);
    ordered = [...wrongFirst, ...rest];
  } else {
    ordered = shuffled;
  }

  const selected = ordered.slice(0, safeCount);
  const batchPool = uniqueMeanings(selected);

  const questions: QuizQuestion[] = [];
  for (const word of selected) {
    const question = buildQuestion(word, batchPool, globalPool, random);
    if (question) questions.push(question);
  }
  return questions;
}
