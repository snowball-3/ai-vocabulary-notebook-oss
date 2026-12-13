import type { WordEntry } from "@/lib/types";

/**
 * 词云布局（纯函数，无第三方库）。
 *
 * 思路：
 * - 权重来自 ECDICT 词频排名（frq 越小越常用），没有词频的旧词用"阶段 / 错误次数"兜底；
 * - 阿基米德螺旋从中心向外找空位，估一个包围盒做碰撞检测（带空间网格加速）；
 * - 如果一遍排得太少（词长/词量大），整体缩小字号重试，取放置最多的一版；
 * - 颜色按复习阶段：新词=琥珀、复习中=墨灰、已掌握=森林绿。
 *
 * 输出坐标以画布中心为原点，渲染时再平移。
 */

export interface WordCloudOptions {
  width?: number;
  height?: number;
  maxWords?: number;
}

export type CloudColor = "forest" | "amber" | "ink-soft";

export interface CloudWord {
  key: string;
  text: string;
  wordId: string;
  meaningCn: string;
  x: number;
  y: number;
  fontSize: number;
  color: CloudColor;
}

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 稳定字符串哈希（FNV-1a），让同一词表每次布局一致 */
function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function pseudoRandom(seed: number): number {
  let value = seed >>> 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  return ((value >>> 0) % 10000) / 10000;
}

function weightOf(word: WordEntry): number {
  const frq = Number(word.lexical?.frq);
  if (Number.isFinite(frq) && frq > 0) {
    return 1 + 4000 / (frq + 200);
  }
  const stage = Math.max(0, Math.min(7, Math.round(word.reviewStage)));
  return 1.2 + stage * 0.18 + Math.min(2, word.wrongCount) * 0.25;
}

function colorOf(word: WordEntry): CloudColor {
  const stage = Math.max(0, Math.round(word.reviewStage));
  if (stage <= 1) return "amber";
  if (stage <= 3) return "ink-soft";
  return "forest";
}

function overlaps(a: Rect, b: Rect, padding: number): boolean {
  return !(
    a.right + padding < b.left ||
    a.left - padding > b.right ||
    a.bottom + padding < b.top ||
    a.top - padding > b.bottom
  );
}

const CELL_SIZE = 80;

/** 空间网格：只跟邻近格子里的已放置词做碰撞检测 */
class Occupancy {
  private cells = new Map<number, Rect[]>();
  private width: number;
  private height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  private key(cx: number, cy: number): number {
    return cy * 1000 + cx;
  }

  private cellsFor(rect: Rect): number[] {
    const minX = Math.floor((rect.left + this.width / 2) / CELL_SIZE);
    const maxX = Math.floor((rect.right + this.width / 2) / CELL_SIZE);
    const minY = Math.floor((rect.top + this.height / 2) / CELL_SIZE);
    const maxY = Math.floor((rect.bottom + this.height / 2) / CELL_SIZE);
    const keys: number[] = [];
    for (let cx = minX; cx <= maxX; cx += 1) {
      for (let cy = minY; cy <= maxY; cy += 1) {
        keys.push(this.key(cx, cy));
      }
    }
    return keys;
  }

  canPlace(rect: Rect): boolean {
    const keys = this.cellsFor(rect);
    for (const cellKey of keys) {
      const list = this.cells.get(cellKey);
      if (!list) continue;
      for (const other of list) {
        if (overlaps(other, rect, 2)) return false;
      }
    }
    return true;
  }

  add(rect: Rect): void {
    for (const cellKey of this.cellsFor(rect)) {
      const list = this.cells.get(cellKey);
      if (list) list.push(rect);
      else this.cells.set(cellKey, [rect]);
    }
  }
}

interface LayoutResult {
  placed: CloudWord[];
  rects: Rect[];
}

/**
 * 用给定字号比例排一版；返回放下的词。
 * scale 越小字号越小、越容易放下。
 */
function layoutOnce(
  candidates: Array<{ word: WordEntry; ratio: number }>,
  width: number,
  height: number,
  scale: number
): LayoutResult {
  const halfWidth = width / 2 - 12;
  const halfHeight = height / 2 - 12;
  const occupancy = new Occupancy(width, height);
  const placed: CloudWord[] = [];
  const rects: Rect[] = [];

  candidates.forEach(({ word, ratio }, order) => {
    const ideal = Math.round((18 + Math.sqrt(ratio) * 38) * scale);
    const fontSteps = [
      ideal,
      Math.round(ideal * 0.82),
      Math.round(ideal * 0.66),
      Math.max(14, Math.round(ideal * 0.52)),
    ];
    const seed = hashString(`${word.id}:${order}`);

    for (const fontSize of fontSteps) {
      if (fontSize < 14) continue;
      const textWidth = Math.max(1, word.word.length) * fontSize * 0.58;
      const textHeight = fontSize * 1.06;
      if (textWidth > width - 16 || textHeight > height - 16) continue;

      for (let attempt = 0; attempt < 2400; attempt += 1) {
        const jitter = pseudoRandom(seed + attempt);
        const angle = attempt * 2.399963 + jitter * 0.9;
        const radius = 2 + Math.sqrt(attempt + 1) * 6.5;
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius * 0.56;

        if (Math.abs(x) + textWidth / 2 > halfWidth) continue;
        if (Math.abs(y) + textHeight / 2 > halfHeight) continue;

        const rect: Rect = {
          left: x - textWidth / 2,
          right: x + textWidth / 2,
          top: y - textHeight / 2,
          bottom: y + textHeight / 2,
        };
        if (!occupancy.canPlace(rect)) continue;

        occupancy.add(rect);
        rects.push(rect);
        placed.push({
          key: `${word.id}-${order}`,
          text: word.word,
          wordId: word.id,
          meaningCn: word.meaningCn,
          x: Math.round(x * 10) / 10,
          y: Math.round(y * 10) / 10,
          fontSize,
          color: colorOf(word),
        });
        return;
      }
    }
  });

  return { placed, rects };
}

export function buildWordCloud(
  words: WordEntry[],
  options: WordCloudOptions = {}
): { width: number; height: number; words: CloudWord[] } {
  const width = options.width ?? 600;
  const height = options.height ?? 400;
  const maxWords = options.maxWords ?? 30;

  const candidates = words
    .filter((word) => word.word && word.meaningCn)
    .map((word) => ({ word, weight: weightOf(word) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, maxWords);

  if (candidates.length === 0) return { width, height, words: [] };

  const maxWeight = candidates[0]?.weight ?? 1;
  const minWeight = candidates[candidates.length - 1]?.weight ?? 1;
  const span = Math.max(0.0001, maxWeight - minWeight);
  const normalized = candidates.map(({ word, weight }) => ({
    word,
    ratio: (weight - minWeight) / span,
  }));

  const target = Math.min(
    candidates.length,
    Math.max(18, Math.round(candidates.length * 0.78))
  );

  let best: LayoutResult = { placed: [], rects: [] };
  for (const scale of [1, 0.86, 0.73, 0.62, 0.52, 0.44]) {
    const result = layoutOnce(normalized, width, height, scale);
    if (result.placed.length > best.placed.length) best = result;
    if (result.placed.length >= target) break;
  }

  // 半径小的先渲染、大词后渲染，避免大词被压在下面
  const ordered = [...best.placed].sort((a, b) => a.fontSize - b.fontSize);
  return { width, height, words: ordered };
}
