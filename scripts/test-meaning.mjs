#!/usr/bin/env node
/**
 * v0.11 释义解析纯函数测试：多行/多词性/去重/格式。
 *
 * 用法：node scripts/test-meaning.mjs
 * 背景：ECDICT 的 translation 用换行分隔词性组，直接渲染会出现
 * 「主要的 adj. 占主导地位的」这类串行（2 万词里约 8000 条受影响）。
 */

const meaningUrl = new URL("../lib/meaning.ts", import.meta.url).href;
const { parseMeaningGroups, distinctPositions, formatMeaningCn, formatMeaningGroup } =
  await import(meaningUrl);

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

section("1. 单行/无词性/空值");
{
  eq("空字符串 → []", parseMeaningGroups("").length, 0);
  eq("null → []", parseMeaningGroups(null).length, 0);
  eq("undefined → []", parseMeaningGroups(undefined).length, 0);
  eq("空白 → []", parseMeaningGroups("   \n  \n").length, 0);

  const single = parseMeaningGroups("adj. 人造的；人工的");
  eq("单行：组数 1", single.length, 1);
  eq("单行：词性", single[0].pos, "adj.");
  eq("单行：义项数", single[0].senses.length, 2);
  eq("单行：首个义项", single[0].senses[0], "人造的");

  const noPos = parseMeaningGroups("人工智能");
  eq("无词性：pos null", noPos[0].pos, null);
  eq("无词性：义项", noPos[0].senses[0], "人工智能");
}

section("2. 多行：同词性合并 / 异词性分行");
{
  // 线上真实样本（predominant）
  const pred = "占优势的；支配其他的；主要的\nadj. 占主导地位的；卓越的";
  const predGroups = parseMeaningGroups(pred);
  eq("predominant：两组", predGroups.length, 2);
  eq("predominant：第二组词性", predGroups[1].pos, "adj.");
  eq("predominant：只有一个词性", distinctPositions(predGroups).join(","), "adj.");
  eq(
    "predominant：同词性合并成一行（不出现中间的 adj.）",
    formatMeaningCn(pred),
    "占优势的；支配其他的；主要的；占主导地位的；卓越的"
  );

  // 不同词性（abandon）
  const ab = "v. 放弃；抛弃；遗弃\nn. 放任；无拘束";
  const abGroups = parseMeaningGroups(ab);
  eq("abandon：两组", abGroups.length, 2);
  eq("abandon：两个词性", distinctPositions(abGroups).join(","), "v.,n.");
  eq("abandon：多词性保留前缀", formatMeaningCn(ab), "v. 放弃；抛弃；遗弃；n. 放任；无拘束");
  eq("abandon：单组文本", formatMeaningGroup(abGroups[1]), "n. 放任；无拘束");
}

section("3. 清洗：去重 / 空白 / 尾标点 / CRLF");
{
  const dup = parseMeaningGroups("v. 放弃；放弃； 抛弃 ");
  eq("同组去重", dup[0].senses.join(","), "放弃,抛弃");

  const trailing = parseMeaningGroups("adj. 人造的；人为的；");
  eq("尾部空义项丢弃", trailing[0].senses.length, 2);

  const crlf = parseMeaningGroups("v. 放弃\r\nn. 放任");
  eq("CRLF 兼容", crlf.length, 2);

  const spaces = parseMeaningGroups("v.   放弃   抛弃");
  eq("多空格折叠", spaces[0].senses[0], "放弃 抛弃");
}

section("4. formatMeaningCn 单组无前缀");
{
  eq("单组去词性", formatMeaningCn("adj. 人造的；人工的"), "人造的；人工的");
  eq("无词性直出", formatMeaningCn("人工智能"), "人工智能");
  eq("空值 → 空串", formatMeaningCn(""), "");
}

console.log(`\n${"─".repeat(52)}`);
console.log(`PASS ${pass} · FAIL ${failures.length}`);
if (failures.length > 0) {
  console.log("\n失败用例：");
  for (const failure of failures) console.log(` - ${failure}`);
  process.exitCode = 1;
} else {
  console.log("v0.11 释义解析纯函数测试全部通过 ✅");
}
