/**
 * 词典释义（meaningCn）解析与格式化（纯函数，无运行时依赖，可被 node 直接 import）。
 *
 * ECDICT 的 translation 用**换行**分隔「词性组」，例如：
 *   "v. 放弃；抛弃；遗弃\nn. 放任；无拘束"      ← 不同词性
 *   "占优势的；支配其他的；主要的\nadj. 占主导地位的；卓越的"  ← 同词性但分两行
 * 直接塞进 <p> 时换行会被折成空格，出现「主要的 adj. 占主导地位的」这种串行。
 *
 * - `parseMeaningGroups`：拆成 `{ pos, senses[] }`，供复习卡 / 详情页按词性分行渲染；
 * - `formatMeaningCn`：折成一行（同词性合并、多词性保留词性前缀），供列表 / 选项 / 标题；
 * - `distinctPositions`：判断是否需要分行（只有一个词性就合并成一行更好读）。
 */

export interface MeaningGroup {
  /** 该组词性标记（保留原文写法，如 "v." / "adj." / "a."），没有则为 null */
  pos: string | null;
  /** 该组义项（已折叠空白、去重、去尾部标点） */
  senses: string[];
}

/** 常见词性标记；只识别不重写（ECDICT 混用 a. / ad. 等写法，改写有误判风险） */
const POS_PREFIX =
  /^(adj|adv|ad|a|n|v|vt|vi|prep|conj|pron|num|art|int|interj|aux|modal|abbr|phr|pl)\.\s*/i;

function cleanSense(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[；;，,、]+$/, "")
    .trim();
}

/** 把 meaningCn 拆成词性组；空/非法 → [] */
export function parseMeaningGroups(meaningCn: string | null | undefined): MeaningGroup[] {
  const raw = typeof meaningCn === "string" ? meaningCn : "";
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const groups: MeaningGroup[] = [];
  for (const line of lines) {
    const match = line.match(POS_PREFIX);
    const pos = match ? `${match[1]}.` : null;
    const body = match ? line.slice(match[0].length) : line;

    const seen = new Set<string>();
    const senses: string[] = [];
    for (const part of body.split(/[；;]/)) {
      const sense = cleanSense(part);
      if (!sense) continue;
      const key = sense.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      senses.push(sense);
    }
    if (senses.length > 0) groups.push({ pos, senses });
  }
  return groups;
}

/** 出现过的词性（按首次出现顺序去重） */
export function distinctPositions(groups: MeaningGroup[]): string[] {
  const out: string[] = [];
  for (const group of groups) {
    if (!group.pos) continue;
    if (!out.includes(group.pos)) out.push(group.pos);
  }
  return out;
}

/**
 * 折成一行：
 * - 只有一个词性（或没有词性）→ 合并所有义项，不写词性前缀（调用方通常另有 partOfSpeech）；
 * - 多个词性 → 每组保留前缀，如 `v. 放弃；抛弃；n. 放任`。
 */
export function formatMeaningCn(meaningCn: string | null | undefined): string {
  const groups = parseMeaningGroups(meaningCn);
  if (groups.length === 0) return "";
  if (distinctPositions(groups).length <= 1) {
    return groups.flatMap((group) => group.senses).join("；");
  }
  return groups
    .map((group) => `${group.pos ? `${group.pos} ` : ""}${group.senses.join("；")}`)
    .join("；");
}

/** 单组的一行文本（多词性分行渲染时用）：`v. 放弃；抛弃` */
export function formatMeaningGroup(group: MeaningGroup): string {
  return `${group.pos ? `${group.pos} ` : ""}${group.senses.join("；")}`;
}
