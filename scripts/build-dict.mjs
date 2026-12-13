#!/usr/bin/env node
/**
 * 生成 ECDICT 词典子集（public/dict/*.json）。
 *
 * 输入（不提交到仓库，见 .gitignore 的 .tmp-ecdict/）：
 *   .tmp-ecdict/hover/package/data/dict.dat  —— dsh-hover-dict@1.2.0 构建的 ECDICT 子集（20,499 词条，JSON）
 *   .tmp-ecdict/cmu/package/index.js         —— cmu-pronouncing-dictionary@3.0.0（ARPAbet，ISC）
 *
 * 输出：
 *   public/dict/<a-z|_other>.json  词头 → 紧凑数组
 *   public/dict/_flex.json         变位形式 → 词头
 *   public/dict/_meta.json         元信息（来源/许可/计数）
 *   public/dict/NOTICE.txt         第三方数据许可与来源说明
 *
 * 数组槽位（与 docs/2026-11-07-ECDICT词典层-实现计划.md §1 一致）：
 *   [phoneticUs, translation, partOfSpeech, collins, oxford, tags, frq, forms, enDefinition]
 *
 * 用法：node scripts/build-dict.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOVER_DAT = path.join(ROOT, ".tmp-ecdict", "hover", "package", "data", "dict.dat");
const CMU_INDEX = path.join(ROOT, ".tmp-ecdict", "cmu", "package", "index.js");
const OUT_DIR = path.join(ROOT, "public", "dict");

const MAX_DEF_LENGTH = 320;
const MAX_TRANSLATION_LENGTH = 900;

// ── ARPAbet → IPA（美式） ────────────────────────────────────
const VOWELS = {
  AA: { stress: "ɑː", unstressed: "ɑ" },
  AE: { stress: "æ", unstressed: "æ" },
  AH: { stress: "ʌ", unstressed: "ə" },
  AO: { stress: "ɔː", unstressed: "ɔ" },
  AW: { stress: "aʊ", unstressed: "aʊ" },
  AY: { stress: "aɪ", unstressed: "aɪ" },
  EH: { stress: "e", unstressed: "e" },
  ER: { stress: "ɜːr", unstressed: "ɚ" },
  EY: { stress: "eɪ", unstressed: "eɪ" },
  IH: { stress: "ɪ", unstressed: "ɪ" },
  IY: { stress: "iː", unstressed: "i" },
  OW: { stress: "oʊ", unstressed: "oʊ" },
  OY: { stress: "ɔɪ", unstressed: "ɔɪ" },
  UH: { stress: "ʊ", unstressed: "ʊ" },
  UW: { stress: "uː", unstressed: "u" },
};

const CONSONANTS = {
  B: "b", CH: "tʃ", D: "d", DH: "ð", F: "f", G: "ɡ", HH: "h",
  JH: "dʒ", K: "k", L: "l", M: "m", N: "n", NG: "ŋ", P: "p",
  R: "r", S: "s", SH: "ʃ", T: "t", TH: "θ", V: "v", W: "w",
  Y: "j", Z: "z", ZH: "ʒ",
};

/**
 * ARPAbet 串 → IPA。音标不带 /.../，由 UI 包。
 * 压力标记会挪到该音节开头（尽量接近标准 IPA 转写）。
 */
export function arpabetToIpa(arpabet) {
  if (typeof arpabet !== "string" || !arpabet.trim()) return null;
  const tokens = arpabet.trim().split(/\s+/);
  const pieces = []; // { ipa, isVowel, stress }

  for (const token of tokens) {
    const match = /^([A-Z]+)([012])?$/.exec(token);
    if (!match) return null;
    const symbol = match[1];
    const stress = match[2] === "0" ? 0 : Number(match[2] ?? 0);
    if (CONSONANTS[symbol]) {
      pieces.push({ ipa: CONSONANTS[symbol], isVowel: false, stress: 0 });
    } else if (VOWELS[symbol]) {
      const value = stress > 0 ? VOWELS[symbol].stress : VOWELS[symbol].unstressed;
      pieces.push({ ipa: value, isVowel: true, stress });
    } else {
      return null;
    }
  }

  // 把重音标记放到音节开头：从重读元音向前回溯连续辅音
  for (let i = 0; i < pieces.length; i += 1) {
    if (!pieces[i].isVowel || pieces[i].stress === 0) continue;
    let start = i;
    while (start > 0 && !pieces[start - 1].isVowel) start -= 1;
    const mark = pieces[i].stress === 1 ? "ˈ" : "ˌ";
    pieces[start].ipa = mark + pieces[start].ipa;
  }

  return pieces.map((piece) => piece.ipa).join("");
}

// ── 词性/变位标签 ────────────────────────────────────────────
const POS_LABELS = {
  "n.": "n.", "v.": "v.", "adj.": "adj.", "adv.": "adv.",
  "prep.": "prep.", "conj.": "conj.", "pron.": "pron.",
  "num.": "num.", "int.": "int.", "aux.": "aux.", "art.": "art.",
};

function cleanPos(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return POS_LABELS[trimmed] ?? trimmed;
}

function barePos(raw) {
  const pos = cleanPos(raw);
  return pos.replace(/\.$/, "");
}

// ── 读取输入 ────────────────────────────────────────────────
if (!fs.existsSync(HOVER_DAT)) {
  console.error(`缺少输入：${HOVER_DAT}\n请先按 docs 说明准备 .tmp-ecdict（npm pack dsh-hover-dict@1.2.0）`);
  process.exit(1);
}

const ecdict = JSON.parse(fs.readFileSync(HOVER_DAT, "utf8"));
let cmu = {};
if (fs.existsSync(CMU_INDEX)) {
  const mod = await import(pathToFileURL(CMU_INDEX).href);
  cmu = mod.dictionary ?? {};
} else {
  console.warn(`警告：缺少 CMU 发音词典（${CMU_INDEX}），本次不生成音标`);
}

const headSet = new Set(Object.keys(ecdict));
const chunks = new Map();
const flex = {};

function chunkKey(word) {
  const first = word.charAt(0);
  return /^[a-z]$/.test(first) ? first : "_other";
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

let entries = 0;
let withPhonetic = 0;
let withTags = 0;
let withForms = 0;

for (const [word, entry] of Object.entries(ecdict)) {
  if (!Array.isArray(entry)) continue;

  // [0] senses: [[pos, [zh...], [en...]?], ...]
  const senseGroups = Array.isArray(entry[0]) ? entry[0] : [];
  const translationLines = [];
  const enParts = [];
  let firstPos = "";
  let firstPosBare = "";

  for (const group of senseGroups) {
    if (!Array.isArray(group)) continue;
    const pos = cleanPos(group[0]);
    const zh = Array.isArray(group[1]) ? group[1].filter((item) => typeof item === "string" && item.trim()) : [];
    const en = Array.isArray(group[2]) ? group[2].filter((item) => typeof item === "string" && item.trim()) : [];
    if (!firstPos && pos) {
      firstPos = pos;
      firstPosBare = barePos(pos);
    }
    if (zh.length > 0) {
      const prefix = pos ? `${pos} ` : "";
      translationLines.push(`${prefix}${zh.join("；")}`.trim());
    }
    if (en.length > 0) enParts.push(...en);
  }

  const translation = translationLines
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  if (!translation) continue; // 没有中文释义的词不进词典

  const tagsRaw = typeof entry[1] === "string" ? entry[1].trim() : "";
  const tags = tagsRaw ? tagsRaw.split(/\s+/).filter(Boolean) : [];
  const frq = typeof entry[2] === "number" && Number.isFinite(entry[2]) ? entry[2] : 0;
  const collins = typeof entry[3] === "number" && Number.isFinite(entry[3]) ? entry[3] : 0;
  const oxford = entry[4] === 1 || entry[4] === true;

  let formsRaw = "";
  for (let i = 5; i < entry.length; i += 1) {
    if (typeof entry[i] === "string") {
      formsRaw = entry[i];
      break;
    }
  }

  const normalized = word.toLowerCase().trim();
  const phonetic = arpabetToIpa(cmu[normalized] ?? cmu[word] ?? "");
  if (phonetic) withPhonetic += 1;

  const value = [
    phonetic ?? null,
    translation.length > MAX_TRANSLATION_LENGTH
      ? `${translation.slice(0, MAX_TRANSLATION_LENGTH - 1)}…`
      : translation,
    firstPosBare || null,
    collins,
    oxford,
    tags.join(" "),
    frq,
    formsRaw,
    enParts.length > 0 ? cleanText(enParts.join("; "), MAX_DEF_LENGTH) : null,
  ];

  const key = chunkKey(normalized);
  if (!chunks.has(key)) chunks.set(key, {});
  const chunk = chunks.get(key);
  if (!Object.prototype.hasOwnProperty.call(chunk, normalized)) {
    chunk[normalized] = value;
  }
  // 查询侧会去掉首尾非字母数字（如 "Mr." → "mr"），这里补一个归一化别名，
  // 否则 Abbr./e.g./Mr. 这类带尾点的缩写查不到。
  const lookupKey = normalized
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[^a-z0-9]+$/, "");
  if (lookupKey && lookupKey !== normalized && !Object.prototype.hasOwnProperty.call(chunk, lookupKey)) {
    chunk[lookupKey] = value;
  }
  entries += 1;

  if (tags.length > 0) withTags += 1;

  // 变位索引：只收「不是独立词头」的形式，词头优先
  if (formsRaw) {
    withForms += 1;
    for (const part of formsRaw.split("/")) {
      const colon = part.indexOf(":");
      if (colon <= 0) continue;
      const form = part.slice(colon + 1).trim().toLowerCase();
      if (!form || form === normalized) continue;
      if (headSet.has(form)) continue;
      if (!flex[form]) flex[form] = normalized;
    }
  }
}

// ── 写文件 ──────────────────────────────────────────────────
fs.mkdirSync(OUT_DIR, { recursive: true });
for (const file of fs.readdirSync(OUT_DIR)) {
  if (file.endsWith(".json") || file === "NOTICE.txt") fs.rmSync(path.join(OUT_DIR, file));
}

const sizeReport = [];
let totalBytes = 0;
for (const [key, map] of [...chunks.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const file = path.join(OUT_DIR, `${key}.json`);
  const json = JSON.stringify(map);
  fs.writeFileSync(file, json);
  totalBytes += Buffer.byteLength(json);
  sizeReport.push([key, Object.keys(map).length, (Buffer.byteLength(json) / 1024).toFixed(0)]);
}

const flexJson = JSON.stringify(flex);
fs.writeFileSync(path.join(OUT_DIR, "_flex.json"), flexJson);

const meta = {
  schema: 1,
  entryCount: entries,
  phoneticCount: withPhonetic,
  builtAt: new Date().toISOString(),
  source: "ECDICT (via dsh-hover-dict@1.2.0 data build)",
  license: "MIT",
  phoneticSource: "CMU Pronouncing Dictionary (cmu-pronouncing-dictionary@3.0.0, ISC; ARPAbet→IPA)",
  formsCount: Object.keys(flex).length,
  chunks: [...chunks.keys()].sort(),
};
fs.writeFileSync(path.join(OUT_DIR, "_meta.json"), JSON.stringify(meta, null, 2));

const notice = `AI 英语生词本 · 本地词典数据说明

本目录的词典数据用于学习，来源与许可如下：

1) 词条释义、词性、考试标签、柯林斯星级、牛津标记、词频、词形变化
   来源：ECDICT — https://github.com/skywind3000/ECDICT
   许可：MIT License（详见上游仓库 LICENSE）
   构建来源：dsh-hover-dict@1.2.0（MIT）data/dict.dat（ECDICT 派生 20,499 词条）

2) 美式音标（ARPAbet 转 IPA）
   来源：CMU Pronouncing Dictionary — https://github.com/cmusphinx/cmudict
   包装：cmu-pronouncing-dictionary@3.0.0（ISC License, Copyright (c) 2015 Zeke Sikelianos）
   说明：构建期用 scripts/build-dict.mjs 将 ARPAbet 转为 IPA；仅作展示用途。

3) 未包含 Tatoeba 例句（如有引用请遵循 CC BY 2.0 FR 并逐句署名）。

重新生成：node scripts/build-dict.mjs（输入文件和许可见 README.md 及 public/dict/licenses/）。
`;
fs.writeFileSync(path.join(OUT_DIR, "NOTICE.txt"), notice);

console.log(`✓ 词条 ${entries} 条，音标 ${withPhonetic} 条，考试标签 ${withTags} 条，词形变化 ${withForms} 条`);
console.log(`✓ 变位索引 ${Object.keys(flex).length} 条`);
console.log(`✓ JSON 总计 ${(totalBytes / 1024 / 1024).toFixed(2)} MB（未压缩），分块：`);
for (const [key, count, kb] of sizeReport) {
  if (Number(kb) >= 100) console.log(`   ${key}: ${count} 词 / ${kb} KB`);
}
console.log(`→ ${path.relative(ROOT, OUT_DIR)}`);
