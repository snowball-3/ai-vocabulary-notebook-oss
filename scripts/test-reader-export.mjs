#!/usr/bin/env node
/**
 * v0.5/v0.6 纯函数测试：CSV/Anki 导出 + 文章阅读解析。
 *
 * 用法：node scripts/test-reader-export.mjs
 * 不依赖网络 / Next / DOM；Node 22.18+/24 直接 import .ts 纯函数。
 */

const exportModuleUrl = new URL("../lib/export.ts", import.meta.url).href;
const readerModuleUrl = new URL("../lib/reader.ts", import.meta.url).href;

const { buildWordsCsv, buildAnkiTsv, buildWordsMarkdown, exportFileName } = await import(
  exportModuleUrl
);
const { MAX_ARTICLE_LENGTH, parseArticle } = await import(readerModuleUrl);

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
function includes(name, haystack, needle) {
  assert(name, typeof haystack === "string" && haystack.includes(needle), haystack);
}
function section(title) {
  console.log(`\n## ${title}`);
}

function makeWord(overrides = {}) {
  return {
    id: "w1",
    word: "abandon",
    normalizedWord: "abandon",
    partOfSpeech: "v.",
    phoneticUs: "əˈbændən",
    phoneticUk: null,
    phoneticSource: "ai",
    meaningCn: "放弃；抛弃",
    meaningEn: "to give up",
    exampleEn: "They abandoned the plan.",
    exampleCn: "他们放弃了计划。",
    collocations: ["abandon a plan"],
    memoryTip: "a-ban-don",
    tags: ["core", "ielts"],
    sourceUrl: null,
    contextExcerpt: null,
    uncertain: false,
    definitionSource: "deepseek",
    audioSource: "browser_tts",
    reviewStage: 0,
    nextReviewAt: "2026-11-13T00:00:00.000Z",
    lastReviewedAt: null,
    correctCount: 0,
    wrongCount: 0,
    createdAt: "2026-11-13T00:00:00.000Z",
    updatedAt: "2026-11-13T00:00:00.000Z",
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────
section("1. CSV：表头 / 空词库 / 基础字段");
{
  const header =
    "word,meaningCn,partOfSpeech,phoneticUs,tags,exampleEn,exampleCn,wordFamily,phrases";
  const emptyCsv = buildWordsCsv([]);
  eq("空词库：仅表头+行尾", emptyCsv, `${header}\r\n`);
  assert("CSV 无 BOM", emptyCsv.charCodeAt(0) !== 0xfeff);

  const csv = buildWordsCsv([
    makeWord({ tags: ["core", "ielts"] }),
    makeWord({
      id: "w2",
      word: "candid",
      normalizedWord: "candid",
      meaningCn: "坦率的",
      partOfSpeech: null,
      phoneticUs: null,
      exampleEn: null,
      exampleCn: null,
      tags: [],
      wordFamily: [
        { word: "candor", pos: "n.", meaningCn: "坦率" },
        { word: "candidly", pos: "adv.", meaningCn: "坦率地" },
      ],
      phrases: [
        { en: "be candid about", cn: "对……坦率" },
        { en: "candid camera", cn: "" },
      ],
      examples: [{ en: "A candid answer.", cn: "坦率的回答。" }],
    }),
  ]);
  const lines = csv.split("\r\n").filter(Boolean);
  eq("CSV 行数 = 表头 + 2 行", lines.length, 3);
  eq("CSV 表头", lines[0], header);
  eq("CSV 第一行 word 列", lines[1].split(",")[0], "abandon");
  includes("CSV tags 分号分隔", lines[1], "core;ielts");
  includes("CSV 空词性仍占位", lines[2], "candid,坦率的,,,,");
  includes("CSV wordFamily 格式", lines[2], "candor(n.)=坦率;candidly(adv.)=坦率地");
  includes("CSV phrases 格式", lines[2], "be candid about=对……坦率;candid camera=");
  includes("CSV 例句回退 examples[0]", lines[2], "A candid answer.");
  includes("CSV 例句中文回退", lines[2], "坦率的回答。");
}

// ─────────────────────────────────────────────────────────────
section("2. CSV：RFC4180 转义（逗号/引号/换行/中文）");
{
  const csv = buildWordsCsv([
    makeWord({
      word: 'say "hi"',
      meaningCn: '放弃, "抛弃"\n第二行',
      tags: ["a,b", 'x"y'],
    }),
  ]);
  assert("含逗号的字段被引号包裹", csv.includes('"放弃, ""抛弃""'));
  assert("引号双写", csv.includes('""抛弃""'));
  assert("字段内换行被保留在引号内", csv.includes("\n第二行"));
  assert("word 列含引号被转义", csv.includes('"say ""hi"""'));
  assert("tags 列含逗号整体加引号", csv.includes('"a,b;x""y"'));

  // 中文逗号不是分隔符，不应触发引号
  const chineseComma = buildWordsCsv([makeWord({ meaningCn: "放弃，抛弃" })]);
  assert("中文逗号不触发 CSV 引号", !chineseComma.includes('"放弃，抛弃"'));
  includes("中文内容原样导出", chineseComma, "放弃，抛弃");
}

// ─────────────────────────────────────────────────────────────
section("3. Anki TSV：directives / 三列 / HTML 转义 / 不串列");
{
  const empty = buildAnkiTsv([]);
  eq("空词库 Anki 行数（仅 directives）", empty.split("\n").filter(Boolean).length, 3);
  assert("Anki 无 BOM", empty.charCodeAt(0) !== 0xfeff);
  includes("Anki separator 指令", empty, "#separator:tab");
  includes("Anki html 指令", empty, "#html:true");
  includes("Anki tags column 指令（三列）", empty, "#tags column:3");

  const tsv = buildAnkiTsv([
    makeWord({
      word: "<b>abandon</b>",
      meaningCn: "第一行\n第二行\t带tab",
      meaningEn: "to <give> up & stop",
      tags: ["core", "ielts", "core", "with space"],
      examples: [
        { en: "They <abandoned> the plan.", cn: "他们放弃了计划。" },
        { en: "Don't abandon it.", cn: "别放弃它。" },
      ],
      wordFamily: [{ word: "abandonment", pos: "n.", meaningCn: "抛弃" }],
      phrases: [{ en: "abandon ship", cn: "弃船" }],
    }),
  ]);
  const lines = tsv.split("\n").filter(Boolean);
  const row = lines[3];
  const fields = row.split("\t");
  eq("Anki 数据行 3 列", fields.length, 3);
  const [front, back, tags] = fields;

  includes("Front 含单词（HTML）", front, "<b>");
  includes("Front 单词 HTML 转义", front, "&lt;b&gt;abandon&lt;/b&gt;");
  includes("Front 含音标", front, "əˈbændən");
  includes("Front 含词性（i 标签）", front, "<i>v.</i>");
  includes("Back 含中文释义", back, "第一行");
  assert("Back 换行转 <br>", back.includes("第一行<br>第二行"));
  assert("Back 无原始 tab", !back.includes("\t"));
  assert("Back tab 转空格", back.includes("带tab") || back.includes("带 tab"));
  includes("Back HTML 转义 <give>", back, "&lt;give&gt;");
  includes("Back 转义 &", back, "&amp;");
  assert("Back 不出现原始 <script> 风险", !back.includes("<give>"));
  includes("Back 含英文释义", back, "to &lt;give&gt; up &amp; stop");
  includes("Back 含例子", back, "They &lt;abandoned&gt; the plan.");
  includes("Back 含例句中文", back, "他们放弃了计划。");
  includes("Back 含词族标题", back, "词族");
  includes("Back 含词族内容", back, "abandonment");
  includes("Back 含短语标题", back, "短语");
  includes("Back 含短语内容", back, "abandon ship");
  includes("Back 使用 <br> 分隔", back, "<br>");

  eq("Tags 列去重+空格分隔", tags, "core ielts with_space");
  assert("Tags 列无 tab", !tags.includes("\t"));
  eq("Anki 数据行数", lines.length - 3, 1);
}

// ─────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────
section("3b. Markdown 导出（Obsidian）：结构 / 缺字段跳过 / 场景标签");
{
  const date = new Date(2026, 10, 13, 12, 0, 0);

  const empty = buildWordsMarkdown([], date);
  includes("Markdown 标题含日期", empty, "# 词汇手册 · 2026-11-13");
  includes("Markdown 空词库计数", empty, "共 0 个词条");
  assert("Markdown 空词库没有词条小节", !empty.includes("\n## "), empty);

  const md = buildWordsMarkdown(
    [
      makeWord({
        examples: [
          {
            en: "Artificial light can disrupt sleep.",
            cn: "人造光会扰乱睡眠。",
            sceneTag: "健康科普",
          },
        ],
        contextAnalysis: {
          semanticLock: "adj. 人造的、非自然的",
          tone: "中性偏书面",
          replacements: ["man-made"],
        },
        synonymNotes: [{ target: "synthetic", note: "多指化学合成" }],
        wordFamily: [{ word: "artificially", pos: "adv.", meaningCn: "人造地" }],
        phrases: [{ en: "artificial intelligence", cn: "人工智能" }],
        collocationItems: [{ en: "artificial light", cn: "人造光" }],
        synonyms: ["synthetic"],
        antonyms: ["natural"],
        etymology: "源自拉丁语 artificium。",
        tags: ["cet4"],
      }),
    ],
    date
  );
  includes("Markdown 词条标题", md, "## abandon");
  includes("Markdown 释义", md, "- **释义**：放弃；抛弃");
  includes(
    "Markdown 例句",
    md,
    "  - Artificial light can disrupt sleep. — 人造光会扰乱睡眠。"
  );
  includes("Markdown 场景标签", md, "（📌 健康科普）");
  includes("Markdown 语境精析", md, "- **当前语义**：adj. 人造的、非自然的");
  includes("Markdown 同义辨析", md, "  - synthetic：多指化学合成");
  includes("Markdown 词族", md, "artificially(adv.) 人造地");
  includes("Markdown 短语", md, "artificial intelligence → 人工智能");
  includes("Markdown 搭配双语", md, "- **常见搭配**：artificial light → 人造光");
  includes("Markdown 标签", md, "#cet4");

  const sparse = buildWordsMarkdown(
    [makeWord({ meaningEn: null, examples: null, exampleEn: null, exampleCn: null, tags: [] })],
    date
  );
  assert("缺字段不输出占位", !sparse.includes("- **英文释义**"), sparse);
  assert("缺例句不输出例句行", !sparse.includes("- **例句**"), sparse);

  // 多行释义（ECDICT 用换行分隔词性组）不能串成一行
  const multiPos = buildWordsMarkdown(
    [makeWord({ meaningCn: "v. 放弃；抛弃\nn. 放任；无拘束" })],
    date
  );
  includes("Markdown 多词性：第一组", multiPos, "- **释义**：v. 放弃；抛弃");
  includes("Markdown 多词性：后续组缩进", multiPos, "  - n. 放任；无拘束");
  assert("Markdown 多词性：不串行", !multiPos.includes("抛弃 n."), multiPos);

  const samePos = buildWordsMarkdown(
    [makeWord({ meaningCn: "占优势的；支配其他的；主要的\nadj. 占主导地位的；卓越的" })],
    date
  );
  includes(
    "Markdown 同词性：合并成一行",
    samePos,
    "- **释义**：占优势的；支配其他的；主要的；占主导地位的；卓越的"
  );
  assert("Markdown 同词性：不出现中间 adj.", !samePos.includes("主要的 adj."), samePos);
  eq("Markdown 文件名", exportFileName("md", new Date(2026, 10, 13)), "ai-vocab-20261113.md");
}

section("4. 导出文件名（本地日期）");
{
  const date = new Date(2026, 10, 13, 23, 59, 0); // 2026-11-13 本地
  eq("CSV 文件名", exportFileName("csv", date), "ai-vocab-20261113.csv");
  eq("Anki 文件名", exportFileName("anki", date), "ai-vocab-anki-20261113.txt");
  assert("默认日期可用", /^ai-vocab-\d{8}\.csv$/.test(exportFileName("csv")));
}

// ─────────────────────────────────────────────────────────────
section("5. Reader：空文本 / 单句 / token 结构");
{
  eq("空字符串 → []", parseArticle("").length, 0);
  eq("纯空白 → []", parseArticle("   \n\t \n").length, 0);

  const single = parseArticle("Hello world");
  eq("单句：1 段", single.length, 1);
  eq("单句：1 句", single[0].sentences.length, 1);
  const sentence = single[0].sentences[0];
  eq("单句 plain", sentence.plain, "Hello world");
  eq("单句 id 稳定格式", sentence.id, "p1-s1");
  eq("tokens 拼回原文", sentence.tokens.map((t) => t.text).join(""), "Hello world");
  const words = sentence.tokens.filter((t) => t.word);
  eq("2 个 word token", words.length, 2);
  eq("word token normalized 小写", words[0].normalized, "hello");
  eq("word token 文本保留大小写", words[0].text, "Hello");
  const spaces = sentence.tokens.filter((t) => !t.word);
  eq("空格是 non-word token", spaces[0].text, " ");
}

// ─────────────────────────────────────────────────────────────
section("6. Reader：段落切分");
{
  const blankSeparated = parseArticle("First.\n\nSecond.");
  eq("空行分 2 段", blankSeparated.length, 2);
  eq("第一段 1 句", blankSeparated[0].sentences.length, 1);
  eq("第二段 1 句", blankSeparated[1].sentences.length, 1);

  const lineSeparated = parseArticle("Line one\nLine two\nLine three");
  eq("单换行也分段", lineSeparated.length, 3);

  const crlf = parseArticle("A.\r\nB.");
  eq("CRLF 分段/分句", crlf.length, 2);
}

// ─────────────────────────────────────────────────────────────
section("7. Reader：分句（缩写/小数/缩略/标点保留）");
{
  const multi = parseArticle("Hello. World!");
  eq("两句", multi[0].sentences.length, 2);
  eq("第一句保留句号", multi[0].sentences[0].plain, "Hello.");
  eq("第二句保留叹号", multi[0].sentences[1].plain, "World!");

  const abbreviation = parseArticle("Mr. Smith went home. He was tired.");
  eq("Mr. 不误拆（共 2 句）", abbreviation[0].sentences.length, 2);
  includes("Mr. 保留在第一句", abbreviation[0].sentences[0].plain, "Mr. Smith went home.");

  const decimal = parseArticle("The price is 3.14 dollars. Fine.");
  eq("小数不误拆（共 2 句）", decimal[0].sentences.length, 2);
  includes("小数保留在第一句", decimal[0].sentences[0].plain, "3.14");

  const initialism = parseArticle("The U.S. Army is here.");
  eq("U.S. 不误拆", initialism[0].sentences.length, 1);

  const ellipsis = parseArticle("Wait... What?!");
  eq("省略号/问叹号分句", ellipsis[0].sentences.length, 2);
  eq("省略号句子", ellipsis[0].sentences[0].plain, "Wait...");
  eq("问叹号句子", ellipsis[0].sentences[1].plain, "What?!");

  const quoted = parseArticle('He said "Go." Then left.');
  eq("引号内句号正确分句", quoted[0].sentences.length, 2);
  includes("收尾引号归入前句", quoted[0].sentences[0].plain, '"Go."');

  const planA = parseArticle("Plan A. Next one.");
  eq("单字母 A. 正常分句", planA[0].sentences.length, 2);

  const chinese = parseArticle("你好。世界！");
  eq("中文句号/叹号分句", chinese[0].sentences.length, 2);
}

// ─────────────────────────────────────────────────────────────
section("8. Reader：英文单词 token（撇号/连字符）");
{
  const parsed = parseArticle("Don't use mother-in-law.");
  const words = parsed[0].sentences[0].tokens.filter((t) => t.word);
  eq("don't 是单词 token", words[0].text, "Don't");
  eq("don't normalized", words[0].normalized, "don't");
  eq("use 是单词 token", words[1].text, "use");
  eq("mother-in-law 是单词 token", words[2].text, "mother-in-law");
  eq("mother-in-law normalized", words[2].normalized, "mother-in-law");

  const curly = parseArticle("Don’t stop");
  const curled = curly[0].sentences[0].tokens.filter((t) => t.word);
  eq("弯撇号 normalized 统一为 '", curled[0].normalized, "don't");

  const punctuation = parseArticle("Stop!");
  const noWordTokens = punctuation[0].sentences[0].tokens.filter((t) => !t.word);
  eq("标点保留为 non-word token", noWordTokens.map((t) => t.text).join(""), "!");
}

// ─────────────────────────────────────────────────────────────
section("9. Reader：id 稳定 / 性能 / 50k 截断");
{
  const article =
    "The quick brown fox. It jumps over the lazy dog!\n\nSecond paragraph here.";
  const first = parseArticle(article);
  const second = parseArticle(article);
  const idsFirst = first.flatMap((p) => p.sentences.map((s) => s.id));
  const idsSecond = second.flatMap((p) => p.sentences.map((s) => s.id));
  eq("两次解析 id 一致", idsFirst.join(","), idsSecond.join(","));
  eq("id 唯一", new Set(idsFirst).size, idsFirst.length);
  assert(
    "id 格式 pN-sM",
    idsFirst.every((id) => /^p\d+-s\d+$/.test(id)),
    idsFirst.join(",")
  );

  // 50k 截断：尾部标记不应出现
  const longText = `${"word ".repeat(12000)}TAILMARK.`;
  assert("测试输入超过 50k", longText.length > MAX_ARTICLE_LENGTH);
  const truncated = parseArticle(longText);
  const plainLength = truncated
    .flatMap((p) => p.sentences)
    .reduce((total, sentence) => total + sentence.plain.length, 0);
  assert("截断后总文本 ≤ 50k", plainLength <= MAX_ARTICLE_LENGTH, plainLength);
  assert(
    "截断后尾部标记不存在",
    !truncated
      .flatMap((p) => p.sentences)
      .some((sentence) => sentence.plain.includes("TAILMARK"))
  );

  // 性能：50k 文章线性解析（宽松阈值，防 O(n²) 回归）
  const perfText = "The quick brown fox jumps over the lazy dog. ".repeat(1000);
  const start = performance.now();
  const parsedPerf = parseArticle(perfText);
  const elapsed = performance.now() - start;
  assert(
    `50k 文章解析耗时合理（实际 ${elapsed.toFixed(1)}ms）`,
    elapsed < 1000,
    `${elapsed}ms`
  );
  assert("性能用例有解析结果", parsedPerf.length > 0);
  // 每句 tokens 拼回 plain（解析完整性抽样）
  const sampleSentence = parsedPerf[0].sentences[0];
  eq(
    "token 拼接等于 plain",
    sampleSentence.tokens.map((t) => t.text).join(""),
    sampleSentence.plain
  );
}

// ─────────────────────────────────────────────────────────────
section("10. Reader：tokens 覆盖全文");
{
  const article =
    "Mr. Smith said: don't worry, it's 3.14! Really?\n\nNew paragraph — “quoted” text.";
  const parsed = parseArticle(article);
  const sentenceTexts = parsed.flatMap((p) => p.sentences.map((s) => s.plain));
  assert("多段解析出句子", sentenceTexts.length >= 3, sentenceTexts.length);
  for (const sentence of parsed.flatMap((p) => p.sentences)) {
    eq(
      `tokens 覆盖句子「${sentence.plain.slice(0, 12)}…」`,
      sentence.tokens.map((t) => t.text).join(""),
      sentence.plain
    );
  }
}

console.log(`\n${"─".repeat(52)}`);
console.log(`PASS ${pass} · FAIL ${failures.length}`);
if (failures.length > 0) {
  console.log("\n失败用例：");
  for (const failure of failures) console.log(` - ${failure}`);
  process.exitCode = 1;
} else {
  console.log("v0.5/v0.6 导出与阅读器纯函数测试全部通过 ✅");
}
