#!/usr/bin/env node
/**
 * 复习逐级提示纯函数测试：node scripts/test-review-hints.mjs
 */
import { buildReviewHints } from "../lib/review-hints.ts";

let passed = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(`${name}${detail ? ` (${detail})` : ""}`);
}

function word(overrides = {}) {
  return {
    id: "w1",
    word: "ulterior",
    normalizedWord: "ulterior",
    partOfSpeech: "adj",
    phoneticSource: "dictionary",
    meaningCn: "隐秘的；将来的",
    collocations: [],
    tags: [],
    uncertain: false,
    definitionSource: "dictionary",
    audioSource: "browser_tts",
    reviewStage: 0,
    nextReviewAt: new Date().toISOString(),
    correctCount: 0,
    wrongCount: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

// 1) 结构提示
{
  const hints = buildReviewHints(word());
  check("有结构提示", hints[0]?.kind === "structure", JSON.stringify(hints));
  check("结构含词性", hints[0]?.text.includes("adj"));
  check("结构含首字母", hints[0]?.text.includes("u"));
  check("结构含字母数", hints[0]?.text.includes("8"));
}

// 2) 词根优先于记忆提示
{
  const hints = buildReviewHints(
    word({ etymology: "来自拉丁语 ultra（超越）", memoryTip: "记忆提示" })
  );
  check("第二级为词根", hints[1]?.kind === "etymology");
  check("词根文本保留", hints[1]?.text.includes("ultra"));
  check("有词根时不同时出现 memory", !hints.some((hint) => hint.kind === "memory"));
}

// 3) 无词根时回退记忆提示
{
  const hints = buildReviewHints(word({ memoryTip: "把 ulterior 想成更远的地方" }));
  check("无词根回退 memory", hints[1]?.kind === "memory");
  check("记忆提示文本", hints[1]?.text.includes("更远"));
}

// 4) 语境提示：词族优先
{
  const hints = buildReviewHints(
    word({
      etymology: "来自 ultra",
      wordFamily: [{ word: "ulteriorly", pos: "adv.", meaningCn: "隐蔽地" }],
      exampleCn: "例句中文",
    })
  );
  check("第三级为词族", hints[2]?.kind === "context");
  check("词族文本", hints[2]?.text.includes("ulteriorly"));
  check("最多 3 条", hints.length === 3);
}

// 5) 无词族回退例句中文
{
  const hints = buildReviewHints(
    word({ memoryTip: "记忆提示", exampleCn: "他帮助她是有隐秘动机的。" })
  );
  check("例句中文线索", hints[2]?.text.includes("隐秘动机"));
}

// 6) 缺失字段不崩
{
  const hints = buildReviewHints(
    word({
      partOfSpeech: null,
      etymology: null,
      memoryTip: null,
      wordFamily: null,
      phrases: null,
      exampleCn: null,
    })
  );
  check("仅有结构提示也可用", hints.length === 1 && hints[0].kind === "structure");
  check("空词条不抛异常", Array.isArray(hints));
}

// 7) 单词卡模式跳过结构提示（只保留词根/记忆/语境）
{
  const hints = buildReviewHints(
    word({ etymology: "来自拉丁语 scrutari（仔细检查）", memoryTip: "联想：仔细看" }),
    { includeStructure: false }
  );
  check("单词卡模式无结构提示", !hints.some((hint) => hint.kind === "structure"));
  check("单词卡模式第一级是词根", hints[0]?.kind === "etymology");
}

console.log(`PASS ${passed} · FAIL ${failures.length}`);
if (failures.length > 0) {
  console.error("失败用例：\n" + failures.join("\n"));
  process.exit(1);
}
console.log("复习提示纯函数测试全部通过 ✅");
