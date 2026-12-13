#!/usr/bin/env node
/**
 * v0.3/v0.8/v0.9/v0.10 词条增强数据层纯函数测试（不请求网络、不依赖 Next 运行时）。
 *
 * 用法：node scripts/test-enrich-v2.mjs
 * 覆盖：lookup-word 归一化（normalizeLookupWordResult）、enrich-word 解析清洗
 * （parseEnrichmentResponse）、zod schema 宽容性、旧字段/new 字段双向派生、
 * v0.8 etymology（完整/超长/非字符串/null/缺失）、超长截断、去重、数量上限、
 * 非法类型、空数组、null 安全。
 */

const mergeModuleUrl = new URL("../lib/schema.ts", import.meta.url).href;
const enrichModuleUrl = new URL(
  "../lib/enrich-word-server.ts",
  import.meta.url
).href;
const typesModuleUrl = new URL("../lib/types.ts", import.meta.url).href;

const {
  ENRICH_LIMITS,
  lookupWordSchema,
  normalizeLookupWordResult,
} = await import(mergeModuleUrl);
const { parseEnrichmentResponse, parseEnrichWordRequest } = await import(
  enrichModuleUrl
);
const { ENRICHMENT_VERSION } = await import(typesModuleUrl);

let pass = 0;
const failures = [];
function assert(name, condition, detail) {
  if (condition) {
    pass += 1;
  } else {
    failures.push(`${name}${detail === undefined ? "" : ` => ${String(detail)}`}`);
  }
}
function eq(name, actual, expected) {
  assert(name, actual === expected, `expected ${String(expected)}, got ${String(actual)}`);
}
function section(title) {
  console.log(`\n## ${title}`);
}

// ─────────────────────────────────────────────────────────────
section("1. lookup-word：完整 JSON / 旧字段派生 / 双向兼容");
{
  const complete = {
    word: "catastrophic",
    normalized_word: "catastrophic",
    part_of_speech: "adj.",
    phonetic_us: "ˌkætəˈstrɑːfɪk",
    phonetic_uk: null,
    meaning_cn: "灾难性的",
    meaning_en: "causing great damage",
    example_en: "The storm was catastrophic.",
    example_cn: "这场风暴是灾难性的。",
    examples: [
      { en: "The storm was catastrophic.", cn: "这场风暴是灾难性的。" },
      { en: "It was a catastrophic failure.", cn: "那是一次灾难性的失败。" },
    ],
    word_family: [
      { word: "catastrophe", pos: "n.", meaning_cn: "灾难" },
      { word: "catastrophically", pos: "adv.", meaning_cn: "灾难性地" },
    ],
    phrases: [{ en: "catastrophic failure", cn: "灾难性故障" }],
    synonyms: ["disastrous", "devastating"],
    antonyms: ["fortunate"],
    collocations: ["catastrophic failure"],
    memory_tip: "catastrophe 的形容词",
    uncertain: false,
  };
  const normalized = normalizeLookupWordResult(complete);
  eq("完整数据：examples 数量", normalized.examples.length, 2);
  eq("完整数据：旧 example_en 保留", normalized.example_en, complete.example_en);
  eq("完整数据：旧 example_cn 保留", normalized.example_cn, complete.example_cn);
  eq("完整数据：word_family 数量", normalized.word_family.length, 2);
  eq("完整数据：词族字段映射", normalized.word_family[1].meaning_cn, "灾难性地");
  eq("完整数据：phrases 数量", normalized.phrases.length, 1);
  eq("完整数据：synonyms", normalized.synonyms.join(","), "disastrous,devastating");
  eq("完整数据：antonyms", normalized.antonyms.join(","), "fortunate");

  const onlyExamples = normalizeLookupWordResult({
    word: "brave",
    normalized_word: "brave",
    meaning_cn: "勇敢的",
    examples: [{ en: "He is brave.", cn: "他很勇敢。" }],
  });
  eq("只有 examples：派生旧 example_en", onlyExamples.example_en, "He is brave.");
  eq("只有 examples：派生旧 example_cn", onlyExamples.example_cn, "他很勇敢。");

  const onlyLegacy = normalizeLookupWordResult({
    word: "brave",
    normalized_word: "brave",
    meaning_cn: "勇敢的",
    example_en: "She is brave.",
    example_cn: "她很勇敢。",
  });
  eq("只有旧字段：生成 examples", onlyLegacy.examples.length, 1);
  eq("只有旧字段：examples[0].en", onlyLegacy.examples[0].en, "She is brave.");
  eq("只有旧字段：examples[0].cn", onlyLegacy.examples[0].cn, "她很勇敢。");
}

// ─────────────────────────────────────────────────────────────
section("1b. v0.8 etymology / v0.9 meaning_cn_extra：常量与版本");
{
  eq("ENRICHMENT_VERSION 已升到 6", ENRICHMENT_VERSION, 6);
  eq("etymology 上限常量 = 300", ENRICH_LIMITS.etymology, 300);
  eq("meaningCnExtra 上限常量 = 4", ENRICH_LIMITS.meaningCnExtra, 4);
  eq("meaningCnExtraLength 上限常量 = 120", ENRICH_LIMITS.meaningCnExtraLength, 120);

  const base = {
    word: "anchor",
    normalized_word: "anchor",
    meaning_cn: "锚",
  };
  const full = normalizeLookupWordResult({
    ...base,
    etymology: "  来自拉丁语 ancora（锚），引申为「稳定/依靠」。  ",
  });
  eq(
    "lookup 词源：完整值 trim 保留",
    full.etymology,
    "来自拉丁语 ancora（锚），引申为「稳定/依靠」。"
  );

  const overlong = normalizeLookupWordResult({
    ...base,
    etymology: "词".repeat(400),
  });
  eq("lookup 词源：超长截断 300", overlong.etymology.length, 300);

  const nonString = normalizeLookupWordResult({ ...base, etymology: 42 });
  eq("lookup 词源：非字符串 → null", nonString.etymology, null);

  const nullValue = normalizeLookupWordResult({ ...base, etymology: null });
  eq("lookup 词源：null → null", nullValue.etymology, null);

  const missing = normalizeLookupWordResult(base);
  eq("lookup 词源：缺失 → null", missing.etymology, null);
}

// ─────────────────────────────────────────────────────────────
section("2. lookup-word：上限 / 截断 / 去重 / 空数组");
{
  const longEn = "a".repeat(700);
  const normalized = normalizeLookupWordResult({
    word: "w",
    normalized_word: "w",
    meaning_cn: "词",
    examples: [
      { en: longEn, cn: "中".repeat(700) },
      { en: "SECOND", cn: "第二" },
      { en: "second", cn: "重复（大小写）" },
      { en: "third", cn: "第三" },
      { en: "fourth", cn: "第四（超出上限）" },
    ],
    word_family: [
      { word: "f".repeat(100), pos: "p".repeat(50), meaning_cn: "m".repeat(300) },
      { word: "family2" },
      { word: "FAMILY2" },
      { word: "family3" },
      { word: "family4" },
      { word: "family5" },
      { word: "family6（超出上限）" },
    ],
    phrases: [
      { en: "p".repeat(150), cn: "c".repeat(300) },
      { en: "phrase2" },
      { en: "PHRASE2" },
      { en: "phrase3" },
      { en: "phrase4" },
      { en: "phrase5（超出上限）" },
    ],
    synonyms: ["s".repeat(100), "SAME", "same", "b", "c", "d"],
    antonyms: ["a1", "a2", "a3", "a4"],
  });
  eq("examples 上限 3", normalized.examples.length, 3);
  eq("examples en 截断 600", normalized.examples[0].en.length, ENRICH_LIMITS.exampleEn);
  eq("examples cn 截断 600", normalized.examples[0].cn.length, ENRICH_LIMITS.exampleCn);
  eq("examples 大小写去重", normalized.examples[1].en, "SECOND");
  assert(
    "examples 不含重复 second",
    normalized.examples.filter((item) => item.en.toLowerCase() === "second").length === 1
  );
  eq("word_family 上限 5", normalized.word_family.length, ENRICH_LIMITS.wordFamily);
  eq("word_family word 截断 64", normalized.word_family[0].word.length, ENRICH_LIMITS.familyWord);
  eq("word_family pos 截断 32", normalized.word_family[0].pos.length, ENRICH_LIMITS.familyPos);
  eq(
    "word_family 释义截断 200",
    normalized.word_family[0].meaning_cn.length,
    ENRICH_LIMITS.familyMeaning
  );
  eq("phrases 上限 4", normalized.phrases.length, ENRICH_LIMITS.phrases);
  eq("phrases en 截断 120", normalized.phrases[0].en.length, ENRICH_LIMITS.phraseEn);
  eq("phrases cn 截断 200", normalized.phrases[0].cn.length, ENRICH_LIMITS.phraseCn);
  eq("synonyms 上限 3", normalized.synonyms.length, ENRICH_LIMITS.synonyms);
  eq("synonyms 截断 64", normalized.synonyms[0].length, ENRICH_LIMITS.synonym);
  eq("antonyms 上限 3", normalized.antonyms.length, ENRICH_LIMITS.antonyms);

  const emptyArrays = normalizeLookupWordResult({
    word: "w",
    normalized_word: "w",
    meaning_cn: "词",
    examples: [],
    word_family: [],
    phrases: [],
    synonyms: [],
    antonyms: [],
  });
  eq("空数组：examples 省略", emptyArrays.examples, undefined);
  eq("空数组：word_family 省略", emptyArrays.word_family, undefined);
  eq("空数组：phrases 省略", emptyArrays.phrases, undefined);
  eq("空数组：synonyms 省略", emptyArrays.synonyms, undefined);
  eq("空数组：antonyms 省略", emptyArrays.antonyms, undefined);
}

// ─────────────────────────────────────────────────────────────
section("3. lookup-word：非法类型 / 脏数组不抛异常");
{
  let threw = false;
  let normalized = null;
  try {
    normalized = normalizeLookupWordResult({
      word: "w",
      normalized_word: "w",
      meaning_cn: "词",
      examples: "not-an-array",
      word_family: [null, 42, { word: "" }, { word: "ok" }],
      phrases: [{ en: 42 }, { en: "ok-phrase" }],
      synonyms: "not-an-array",
      antonyms: [42, null, "ok"],
    });
  } catch {
    threw = true;
  }
  eq("非法类型不抛异常", threw, false);
  eq("非法 examples 予 undefined", normalized.examples, undefined);
  eq("word_family 只保留有效项", normalized.word_family.length, 1);
  eq("word_family 有效项", normalized.word_family[0].word, "ok");
  eq("phrases 只保留有效项", normalized.phrases.length, 1);
  eq("synonyms 非数组 → undefined", normalized.synonyms, undefined);
  eq("antonyms 过滤非法项", normalized.antonyms.join(","), "ok");

  // zod 宽容：旧响应无新字段仍可解析；新字段类型错误时整体 catch 掉但主字段保留
  const legacyParsed = lookupWordSchema.safeParse({
    word: "abandon",
    normalized_word: "abandon",
    meaning_cn: "放弃",
  });
  eq("zod 旧响应可解析", legacyParsed.success, true);

  const badNewFields = lookupWordSchema.safeParse({
    word: "abandon",
    normalized_word: "abandon",
    meaning_cn: "放弃",
    examples: "oops",
    word_family: { bad: true },
    synonyms: [1, 2],
    etymology: 42,
  });
  eq("zod 新字段坏类型仍解析成功", badNewFields.success, true);
  if (badNewFields.success) {
    eq("zod 坏 examples → undefined（catch）", badNewFields.data.examples, undefined);
    eq("zod 坏 word_family → undefined（catch）", badNewFields.data.word_family, undefined);
    eq("zod 坏 synonyms → undefined（catch）", badNewFields.data.synonyms, undefined);
    eq("zod 坏 etymology → undefined（catch）", badNewFields.data.etymology, undefined);
  }

  const goodNewFields = lookupWordSchema.safeParse({
    word: "abandon",
    normalized_word: "abandon",
    meaning_cn: "放弃",
    examples: [{ en: "He abandoned it.", cn: "他放弃了。" }],
    word_family: [{ word: "abandonment", pos: "n.", meaning_cn: "抛弃" }],
    phrases: [{ en: "abandon ship", cn: "弃船" }],
    synonyms: ["desert"],
    antonyms: ["keep"],
    etymology: "源自古法语 abandoner（交给他人支配）。",
  });
  eq("zod 新字段正常解析", goodNewFields.success, true);
  if (goodNewFields.success) {
    eq("zod examples 解析", goodNewFields.data.examples.length, 1);
    eq("zod word_family 解析", goodNewFields.data.word_family[0].word, "abandonment");
    eq("zod phrases 解析", goodNewFields.data.phrases[0].en, "abandon ship");
    eq("zod synonyms 解析", goodNewFields.data.synonyms[0], "desert");
    eq(
      "zod etymology 解析",
      goodNewFields.data.etymology,
      "源自古法语 abandoner（交给他人支配）。"
    );
  }
}

// ─────────────────────────────────────────────────────────────
section("4. enrich-word：完整 JSON / 旧字段派生");
{
  const complete = parseEnrichmentResponse({
    example_en: "The storm was catastrophic.",
    example_cn: "这场风暴是灾难性的。",
    examples: [
      { en: "The storm was catastrophic.", cn: "这场风暴是灾难性的。" },
      { en: "It caused catastrophic damage.", cn: "它造成了灾难性的破坏。" },
    ],
    word_family: [
      { word: "catastrophe", pos: "n.", meaning_cn: "灾难" },
      { word: "catastrophically", pos: "adv.", meaning_cn: "灾难性地" },
    ],
    phrases: [{ en: "catastrophic failure", cn: "灾难性故障" }],
    synonyms: ["disastrous", "devastating"],
    antonyms: ["fortunate"],
    meaning_en: "causing great damage",
    memory_tip: "catastrophe 的形容词",
    etymology: "来自希腊语 katastrophē（颠覆），kata-（向下）+ strophe（转）。",
    meaning_cn_extra: ["v. 造成灾难", "n. 灾难性事件"],
    collocations: ["catastrophic failure", "catastrophic failure", ""],
    uncertain: false,
  });
  assert("完整输出非 null", complete !== null);
  eq("完整输出：examples 数量", complete.examples.length, 2);
  eq("完整输出：旧 example_en", complete.example_en, "The storm was catastrophic.");
  eq("完整输出：旧 example_cn", complete.example_cn, "这场风暴是灾难性的。");
  eq("完整输出：word_family", complete.word_family[1].word, "catastrophically");
  eq("完整输出：phrases", complete.phrases[0].en, "catastrophic failure");
  eq("完整输出：synonyms", complete.synonyms.join(","), "disastrous,devastating");
  eq("完整输出：antonyms", complete.antonyms.join(","), "fortunate");
  eq("完整输出：meaning_en", complete.meaning_en, "causing great damage");
  eq("完整输出：memory_tip", complete.memory_tip, "catastrophe 的形容词");
  eq(
    "完整输出：etymology",
    complete.etymology,
    "来自希腊语 katastrophē（颠覆），kata-（向下）+ strophe（转）。"
  );
  eq("完整输出：meaning_cn_extra 数量", complete.meaning_cn_extra.length, 2);
  eq("完整输出：meaning_cn_extra[0]", complete.meaning_cn_extra[0], "v. 造成灾难");
  eq("完整输出：collocations 去重去空", complete.collocations.join(","), "catastrophic failure");
  eq("完整输出：uncertain", complete.uncertain, false);

  const onlyExamples = parseEnrichmentResponse({
    examples: [{ en: "He is brave.", cn: "他很勇敢。" }],
  });
  eq("只有 examples：旧 example_en 派生", onlyExamples.example_en, "He is brave.");
  eq("只有 examples：旧 example_cn 派生", onlyExamples.example_cn, "他很勇敢。");
  eq("只有 examples：无 word_family 字段", onlyExamples.word_family, undefined);
  eq("只有 examples：无 meaning_cn_extra 字段", onlyExamples.meaning_cn_extra, undefined);

  const onlyLegacy = parseEnrichmentResponse({
    example_en: "She is brave.",
    example_cn: "她很勇敢。",
    meaning_en: "not afraid",
    collocations: [],
    uncertain: true,
  });
  eq("只有旧字段：examples 生成", onlyLegacy.examples.length, 1);
  eq("只有旧字段：examples[0].en", onlyLegacy.examples[0].en, "She is brave.");
  eq("只有旧字段：examples[0].cn", onlyLegacy.examples[0].cn, "她很勇敢。");
  eq("只有旧字段：uncertain", onlyLegacy.uncertain, true);
}

// ─────────────────────────────────────────────────────────────
section("5. enrich-word：上限 / 截断 / 去重 / 非法类型");
{
  const longEn = "b".repeat(700);
  const normalized = parseEnrichmentResponse({
    examples: [
      { en: longEn, cn: "中".repeat(700) },
      { en: "DUP", cn: "一" },
      { en: "dup", cn: "重复" },
      { en: "third", cn: "三" },
      { en: "fourth", cn: "四（超上限）" },
    ],
    word_family: [
      { word: "w".repeat(100), pos: "p".repeat(40), meaning_cn: "m".repeat(300) },
      { word: "FAM2" },
      { word: "fam2" },
      { word: "fam3" },
      { word: "fam4" },
      { word: "fam5" },
      { word: "fam6（超上限）" },
    ],
    phrases: [
      { en: "p".repeat(200), cn: "c".repeat(300) },
      { en: "PHRASE2" },
      { en: "phrase2" },
      { en: "phrase3" },
      { en: "phrase4" },
      { en: "phrase5（超上限）" },
    ],
    synonyms: [42, null, "S".repeat(100), "same", "SAME"],
    antonyms: ["a".repeat(100), "A".repeat(100)],
    meaning_en: 123,
    memory_tip: null,
    etymology: "词".repeat(400),
    collocations: ["ok", "c".repeat(100), "ok"],
    uncertain: "yes",
  });
  eq("enrich examples 上限 3", normalized.examples.length, 3);
  eq("enrich examples en 截断 600", normalized.examples[0].en.length, 600);
  eq("enrich examples cn 截断 600", normalized.examples[0].cn.length, 600);
  eq("enrich 重复项保留首个大小写", normalized.examples[1].en, "DUP");
  eq("enrich word_family 上限 5", normalized.word_family.length, 5);
  eq("enrich family word 截断 64", normalized.word_family[0].word.length, 64);
  eq("enrich family pos 截断 32", normalized.word_family[0].pos.length, 32);
  eq("enrich family meaning 截断 200", normalized.word_family[0].meaning_cn.length, 200);
  eq("enrich phrases 上限 4", normalized.phrases.length, 4);
  eq("enrich phrase en 截断 120", normalized.phrases[0].en.length, 120);
  eq("enrich phrase cn 截断 200", normalized.phrases[0].cn.length, 200);
  eq("enrich synonyms 过滤非字符串+去重+上限", normalized.synonyms.join(","), "S".repeat(64) + ",same");
  eq("enrich antonyms 去重（大小写）+截断", normalized.antonyms.length, 1);
  eq("enrich antonyms 截断 64", normalized.antonyms[0].length, 64);
  eq("enrich meaning_en 非法类型 → null", normalized.meaning_en, null);
  eq("enrich memory_tip null 保留", normalized.memory_tip, null);
  eq("enrich etymology 超长截断 300", normalized.etymology.length, 300);
  eq("enrich collocations 清洗", normalized.collocations.join(","), "ok");
  eq("enrich uncertain 非法类型 → false", normalized.uncertain, false);
}

// ─────────────────────────────────────────────────────────────
section("5b. v0.9 meaning_cn_extra：正常/重复/词典义去重/上限/坏类型");
{
  const base = {
    examples: [{ en: "Anchor it.", cn: "把它固定住。" }],
  };

  // 正常：保留格式与顺序
  const normal = parseEnrichmentResponse(
    { ...base, meaning_cn_extra: ["v. 锚定", "n. 主持人"] },
    "n. 锚"
  );
  eq("补充义项：正常保留 2 条", normal.meaning_cn_extra.length, 2);
  eq("补充义项：保留顺序/格式", normal.meaning_cn_extra[0], "v. 锚定");
  eq("补充义项：第二条", normal.meaning_cn_extra[1], "n. 主持人");

  // 重复（忽略大小写/空格）去重
  const duplicated = parseEnrichmentResponse(
    {
      ...base,
      meaning_cn_extra: ["v. 锚定", "V. 锚定", "  v.  锚定  "],
    },
    ""
  );
  eq("补充义项：重复去重", duplicated.meaning_cn_extra.length, 1);
  eq("补充义项：去重保留首个", duplicated.meaning_cn_extra[0], "v. 锚定");

  // 与词典义重复（相同/包含关系）丢弃
  const filtered = parseEnrichmentResponse(
    {
      ...base,
      meaning_cn_extra: [
        "n. 锚", // 与词典义完全相同
        "v. 放弃", // 与词典义片段完全相同
        "v. 放弃；抛弃", // 包含词典义片段
        "adj. 稳定的", // 不重复 → 保留
        "v. 主持", // 不重复 → 保留
      ],
    },
    "n. 锚；v. 放弃"
  );
  eq("补充义项：词典义重复项被过滤", filtered.meaning_cn_extra.length, 2);
  eq("补充义项：过滤后保留第一个非重复项", filtered.meaning_cn_extra[0], "adj. 稳定的");
  eq("补充义项：过滤后保留第二个非重复项", filtered.meaning_cn_extra[1], "v. 主持");

  // 超长截断 / 非字符串项过滤 / 上限 4 / 空数组省略
  const cleaned = parseEnrichmentResponse(
    {
      ...base,
      meaning_cn_extra: [
        "v. " + "词".repeat(300), // 超长 → 截断 120
        42,
        null,
        { bad: true },
        "a. 一",
        "b. 二",
        "c. 三",
        "d. 四",
        "e. 五（超出上限）",
      ],
    },
    ""
  );
  eq("补充义项：上限 4 条", cleaned.meaning_cn_extra.length, 4);
  eq("补充义项：超长截断 120", cleaned.meaning_cn_extra[0].length, 120);
  eq("补充义项：非字符串项被忽略", cleaned.meaning_cn_extra[1], "a. 一");
  eq("补充义项：上限保留前 4 条", cleaned.meaning_cn_extra[3], "c. 三");

  const emptyArray = parseEnrichmentResponse({
    ...base,
    meaning_cn_extra: [],
  });
  eq("补充义项：空数组 → 不返回字段", emptyArray.meaning_cn_extra, undefined);

  const nonArray = parseEnrichmentResponse({
    ...base,
    meaning_cn_extra: "not-an-array",
  });
  eq("补充义项：非数组 → 不返回字段", nonArray.meaning_cn_extra, undefined);

  const missing = parseEnrichmentResponse(base);
  eq("补充义项：缺失 → 不返回字段", missing.meaning_cn_extra, undefined);

  const allInvalid = parseEnrichmentResponse({
    ...base,
    meaning_cn_extra: [42, null, {}],
  });
  eq("补充义项：全非法项 → 不返回字段", allInvalid.meaning_cn_extra, undefined);

  // 旧字段与 etymology 不受影响
  const coexisting = parseEnrichmentResponse(
    {
      ...base,
      etymology: "来自拉丁语 ancora（锚）。",
      meaning_cn_extra: ["v. 锚定"],
    },
    "n. 锚"
  );
  eq("补充义项：etymology 保持不变", coexisting.etymology, "来自拉丁语 ancora（锚）。");
  eq("补充义项：旧 example_en 兼容", coexisting.example_en, "Anchor it.");
}

// ─────────────────────────────────────────────────────────────
section("5c. v0.10 phonetic：缺音标才生成 / 清洗 / 已有音标不生成");
{
  const base = {
    examples: [{ en: "She looks sulky.", cn: "她看起来闷闷不乐。" }],
  };

  // 请求未提供音标（默认 allowPhonetic=true）：返回并清洗（去斜杠/方括号）
  const generated = parseEnrichmentResponse({
    ...base,
    phonetic_us: "/ˈsʌlki/",
    phonetic_uk: "[ˈsʌlki]",
  });
  eq("AI 音标：美式去斜杠", generated.phonetic_us, "ˈsʌlki");
  eq("AI 音标：英式去方括号", generated.phonetic_uk, "ˈsʌlki");

  // 已有音标（allowPhonetic=false）：忽略模型音标
  const notAllowed = parseEnrichmentResponse(
    {
      ...base,
      phonetic_us: "/ˈsʌlki/",
      phonetic_uk: "/ˈsʌlki/",
    },
    "",
    { allowPhonetic: false }
  );
  eq("已有音标：美式不生成", notAllowed.phonetic_us, null);
  eq("已有音标：英式不生成", notAllowed.phonetic_uk, null);

  // 显式 allowPhonetic=true + meaningCn 第二参数兼容
  const explicitAllow = parseEnrichmentResponse(
    {
      ...base,
      phonetic_us: "/ˈsʌlki/",
      phonetic_uk: null,
    },
    "闷闷不乐的",
    { allowPhonetic: true }
  );
  eq("显式 allow 音标：美式保留", explicitAllow.phonetic_us, "ˈsʌlki");
  eq("显式 allow 音标：英式 null", explicitAllow.phonetic_uk, null);

  // 空 / 空白 / 纯斜杠 / 非字符串 → null
  const empties = parseEnrichmentResponse({
    ...base,
    phonetic_us: "  //  ",
    phonetic_uk: 42,
  });
  eq("AI 音标：纯斜杠/空白 → null", empties.phonetic_us, null);
  eq("AI 音标：非字符串 → null", empties.phonetic_uk, null);

  // 超长截断 64
  const overlong = parseEnrichmentResponse({
    ...base,
    phonetic_us: "/" + "ə".repeat(200) + "/",
    phonetic_uk: "ˈ".repeat(200),
  });
  eq("AI 音标：超长截断 64", overlong.phonetic_us.length, 64);
  eq("AI 音标：无包裹超长截断 64", overlong.phonetic_uk.length, 64);

  // 旧服务端响应没有音标字段 → 两个 null（字段存在，客户端宽容）
  const legacy = parseEnrichmentResponse(base);
  eq("旧响应：phonetic_us null", legacy.phonetic_us, null);
  eq("旧响应：phonetic_uk null", legacy.phonetic_uk, null);

  // 旧字段与 v0.8/v0.9 字段不受影响
  const coexisting = parseEnrichmentResponse({
    ...base,
    example_en: "Legacy example.",
    example_cn: "旧例句。",
    etymology: "来自中古英语 sulken。",
    meaning_cn_extra: ["adj. 生闷气的"],
    phonetic_us: "/ˈsʌlki/",
  });
  eq("音标：旧 example_en 不变", coexisting.example_en, "Legacy example.");
  eq("音标：etymology 不变", coexisting.etymology, "来自中古英语 sulken。");
  eq("音标：meaning_cn_extra 不变", coexisting.meaning_cn_extra[0], "adj. 生闷气的");
}

// ─────────────────────────────────────────────────────────────
section("6. enrich-word：空/缺失/非法输入安全");
{
  const emptyExamplesWithLegacy = parseEnrichmentResponse({
    examples: [],
    example_en: "Fallback sentence.",
    example_cn: "兜底例句。",
  });
  eq("空 examples + 旧字段 → 仍可解析", emptyExamplesWithLegacy.examples.length, 1);
  eq("空 examples + 旧字段 → 旧字段保留", emptyExamplesWithLegacy.example_en, "Fallback sentence.");

  const noExamples = parseEnrichmentResponse({ examples: [], word_family: [] });
  eq("完全没例句 → null", noExamples, null);

  eq("非对象输入 → null", parseEnrichmentResponse("oops"), null);
  eq("null 输入 → null", parseEnrichmentResponse(null), null);
  eq("数组输入 → null", parseEnrichmentResponse([]), null);

  const weirdTypes = parseEnrichmentResponse({
    examples: [{ en: "Valid.", cn: null }, "bad", { en: 42 }],
    word_family: "bad",
    phrases: 42,
    synonyms: "bad",
    antonyms: { bad: true },
    etymology: "  ", // 纯空白 → null
    collocations: "bad",
    uncertain: "no",
  });
  eq("脏类型：保留有效例句", weirdTypes.examples.length, 1);
  eq("脏类型：cn null", weirdTypes.examples[0].cn, null);
  eq("脏类型：word_family 省略", weirdTypes.word_family, undefined);
  eq("脏类型：空白 etymology → null", weirdTypes.etymology, null);
  eq("脏类型：collocations 空数组", weirdTypes.collocations.length, 0);
  eq("脏类型：uncertain=false", weirdTypes.uncertain, false);

  // v0.8 etymology：null / 非字符串 / 缺失
  const etymologyNull = parseEnrichmentResponse({
    examples: [{ en: "Anchor it.", cn: "把它固定住。" }],
    etymology: null,
  });
  eq("etymology null → null", etymologyNull.etymology, null);

  const etymologyNonString = parseEnrichmentResponse({
    examples: [{ en: "Anchor it.", cn: "把它固定住。" }],
    etymology: 42,
  });
  eq("etymology 非字符串 → null", etymologyNonString.etymology, null);

  const etymologyMissing = parseEnrichmentResponse({
    examples: [{ en: "Anchor it.", cn: "把它固定住。" }],
  });
  eq("etymology 缺失 → null", etymologyMissing.etymology, null);

  const etymologyTrimmed = parseEnrichmentResponse({
    examples: [{ en: "Anchor it.", cn: "把它固定住。" }],
    etymology: "  来自拉丁语 ancora（锚）。  ",
  });
  eq("etymology 完整值 trim", etymologyTrimmed.etymology, "来自拉丁语 ancora（锚）。");

  // 请求校验：非法类型不抛
  eq("请求校验：非对象", parseEnrichWordRequest(null).ok, false);
  eq("请求校验：缺 word", parseEnrichWordRequest({ meaningCn: "x" }).ok, false);
  eq(
    "请求校验：合法",
    parseEnrichWordRequest({ word: "abandon", meaningCn: "放弃" }).ok,
    true
  );
}

// ─────────────────────────────────────────────────────────────
section("7. v0.11 语境精析 / 同义辨析 / 例句场景标签");
{
  const lookupFull = normalizeLookupWordResult({
    word: "artificial",
    normalized_word: "artificial",
    meaning_cn: "人造的；虚假的",
    examples: [
      {
        en: "Artificial light can disrupt sleep.",
        cn: "人造光会扰乱睡眠。",
        scene_tag: "健康科普",
      },
    ],
    context_analysis: {
      semantic_lock: "adj. 人造的、非自然的",
      tone: "中性偏书面",
      contextual_synonyms: ["man-made", "synthetic"],
    },
    synonym_notes: [
      { target: "synthetic", note: "多指化学合成，比 artificial 更强调工艺" },
    ],
    collocation_items: [
      { en: "artificial light", cn: "人造光" },
      { en: "Artificial Light", cn: "重复项" },
      { en: "artificial", cn: "" },
    ],
  });
  eq("lookup scene_tag 保留", lookupFull.examples[0].scene_tag, "健康科普");
  eq("lookup semantic_lock", lookupFull.context_analysis.semantic_lock, "adj. 人造的、非自然的");
  eq("lookup tone", lookupFull.context_analysis.tone, "中性偏书面");
  eq(
    "lookup contextual_synonyms",
    lookupFull.context_analysis.contextual_synonyms.join(","),
    "man-made,synthetic"
  );
  eq("lookup synonym_notes target", lookupFull.synonym_notes[0].target, "synthetic");
  eq("lookup 搭配双语：去重", lookupFull.collocation_items.length, 2);
  eq("lookup 搭配双语：cn 保留", lookupFull.collocation_items[0].cn, "人造光");

  const lookupBare = normalizeLookupWordResult({
    word: "artificial",
    normalized_word: "artificial",
    meaning_cn: "人造的",
  });
  eq("无原文：context_analysis → undefined", lookupBare.context_analysis, undefined);
  eq("无辨析：synonym_notes → undefined", lookupBare.synonym_notes, undefined);
  eq("无例句：examples → undefined", lookupBare.examples, undefined);

  const lookupDirty = normalizeLookupWordResult({
    word: "artificial",
    normalized_word: "artificial",
    meaning_cn: "人造的",
    examples: [{ en: "Hello.", cn: "你好。", scene_tag: "场".repeat(40) }],
    context_analysis: {
      semantic_lock: "锁".repeat(400),
      tone: "",
      contextual_synonyms: ["a", "b", "c", "d", "e"],
    },
    synonym_notes: [
      { target: "x", note: "n".repeat(400) },
      { target: "X", note: "重复 target" },
      { target: "", note: "空 target" },
    ],
    collocation_items: [
      { en: "c".repeat(90), cn: "说".repeat(200) },
      { en: "C".repeat(90), cn: "重复" },
      { en: "", cn: "空" },
    ],
  });
  eq("scene_tag 截断 24", lookupDirty.examples[0].scene_tag.length, 24);
  eq("semantic_lock 截断 240", lookupDirty.context_analysis.semantic_lock.length, 240);
  eq(
    "contextual_synonyms 上限 3",
    lookupDirty.context_analysis.contextual_synonyms.length,
    3
  );
  eq("synonym_notes 去重 + 坏项丢弃", lookupDirty.synonym_notes.length, 1);
  eq("synonym note 截断 200", lookupDirty.synonym_notes[0].note.length, 200);
  eq("搭配 en 截断 64", lookupDirty.collocation_items[0].en.length, 64);
  eq("搭配 cn 截断 120", lookupDirty.collocation_items[0].cn.length, 120);
  eq("搭配去重（大小写）", lookupDirty.collocation_items.length, 1);

  const enriched = parseEnrichmentResponse({
    examples: [
      {
        en: "Artificial light can disrupt sleep.",
        cn: "人造光会扰乱睡眠。",
        scene_tag: "健康科普",
      },
    ],
    context_analysis: {
      semantic_lock: "adj. 人造的",
      tone: "中性",
      contextual_synonyms: ["man-made"],
    },
    synonym_notes: [{ target: "synthetic", note: "化学合成" }],
    collocation_items: [{ en: "artificial light", cn: "人造光" }],
  });
  eq("enrich scene_tag", enriched.examples[0].scene_tag, "健康科普");
  eq("enrich semantic_lock", enriched.context_analysis.semantic_lock, "adj. 人造的");
  eq("enrich synonym_notes 条数", enriched.synonym_notes.length, 1);
  eq("enrich collocation_items", enriched.collocation_items[0].cn, "人造光");

  const enrichedNoCtx = parseEnrichmentResponse({
    examples: [{ en: "Anchor it.", cn: "把它固定住。" }],
  });
  eq("enrich 无原文：context_analysis → null", enrichedNoCtx.context_analysis, null);
  eq("enrich 无辨析：synonym_notes 空数组", enrichedNoCtx.synonym_notes.length, 0);
}

console.log(`\n${"─".repeat(52)}`);
console.log(`PASS ${pass} · FAIL ${failures.length}`);
if (failures.length > 0) {
  console.log("\n失败用例：");
  for (const failure of failures) console.log(` - ${failure}`);
  process.exitCode = 1;
} else {
  console.log("v0.3/v0.8/v0.9/v0.10 词条增强纯函数测试全部通过 ✅");
}
