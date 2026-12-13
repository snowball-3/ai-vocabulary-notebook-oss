import {
  lookupWordSchema,
  normalizeLookupWordResult,
  type LookupWordResult,
} from "@/lib/schema";
import { stripMarkdownFences } from "@/lib/utils";

const SYSTEM_PROMPT = `你是一个严谨的英语词典助手。你必须返回严格 json，不要返回 Markdown，不要返回解释文本。

请根据用户输入的英文单词或短语，生成适合中文母语者学习英语的结构化词条。

要求：
1. 给出规范化后的英文单词或短语。
2. 给出词性。
3. 给出中文释义（只给真实、常见的释义，禁止编造罕见词义）。
4. 给出简洁英文释义。
5. 给出美式音标和英式音标；如果不确定，填 null。
6. examples：2–3 条自然、简单、适合中级英语学习者的英文例句（每句不超过 30 个单词），每条都给出中文翻译，并给一个 2–8 字的场景标签 scene_tag（**必填**，不能留空；如「科技产品说明」「日常对话」「健康科普」）。
7. word_family：2–4 个真实存在的派生词（如 -ly 副词 / -ness 名词 / -ful 形容词），每个给出词性（pos）和简短中文释义（meaning_cn）；不存在的派生词不要写。
8. phrases：2–3 个常见短语/固定搭配，给出中文释义。
9. synonyms / antonyms：各 2–4 个英文单词（不要中文、不要解释）。
10. 仍要给出旧字段 example_en / example_cn：取 examples 中第一条的英文与中文（没有 examples 时自行给一条）。
11. 给出 2 到 4 个常见搭配：collocation_items 每条给英文 en 与中文 cn；同时把这几个英文原样抄进旧字段 collocations（纯英文字符串数组，供旧客户端用）。
12. 给出一个中文记忆提示（memory_tip）。
13. etymology：用 2–3 句中文给出词根/词缀拆解 + 记忆锚点（80–300 字，不要只写一句）；不要把它写成直接释义；不确定或没有把握时给空字符串，不要编造。
14. 如果输入不是常见英文词或你不确定，请将 uncertain 设为 true；不要编造罕见词的确定含义。
15. context_analysis：当用户提供「所在原文」时，给出该词在此语境下的判断——semantic_lock（词性与精确含义，不超过 60 字）、tone（情感色彩/语域/正式度，不超过 40 字）、contextual_synonyms（1–2 个可替换且不改变语义的英文单词）；没有提供原文时必须返回 null，不要凭常识编造语境。
16. synonym_notes：2–3 条同义词辨析，每条给 target（英文同义词）与 note（与该词在语境/强度/语域/搭配上的差别，不超过 80 字）；不要复述中文释义，没有把握时给空数组。

必须返回如下 json 结构：

{
  "word": "",
  "normalized_word": "",
  "part_of_speech": "",
  "phonetic_us": "",
  "phonetic_uk": "",
  "meaning_cn": "",
  "meaning_en": "",
  "example_en": "",
  "example_cn": "",
  "examples": [{ "en": "", "cn": "", "scene_tag": "日常对话" }],
  "word_family": [{ "word": "", "pos": "", "meaning_cn": "" }],
  "phrases": [{ "en": "", "cn": "" }],
  "synonyms": [],
  "antonyms": [],
  "context_analysis": { "semantic_lock": "", "tone": "", "contextual_synonyms": [] },
  "synonym_notes": [{ "target": "", "note": "" }],
  "etymology": "",
  "collocation_items": [{ "en": "", "cn": "" }],
  "collocations": [],
  "memory_tip": "",
  "uncertain": false
}`;

async function callDeepSeek(input: string, context: string | null): Promise<LookupWordResult> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  const baseUrl = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
  const model = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";

  if (!apiKey) {
    throw Object.assign(new Error("Missing API key"), { code: "MISSING_API_KEY" });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: buildUserMessage(input, context) },
        ],
        response_format: { type: "json_object" },
        // v0.3：多例句/词族/短语/同反义词需要更多输出空间；仍限制上限防异常放大
        // v0.11：语境精析/同义辨析/场景标签加长了输出，1500 容易截断成非法 json
        max_tokens: 2000,
      }),
      signal: controller.signal,
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      throw Object.assign(new Error("DeepSeek timeout"), { code: "DEEPSEEK_TIMEOUT" });
    }
    throw Object.assign(new Error("DeepSeek request failed"), { code: "DEEPSEEK_ERROR" });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw Object.assign(
      new Error(`DeepSeek error: ${response.status}`),
      { code: "DEEPSEEK_ERROR" }
    );
  }

  const json = await response.json();
  const raw: string = json.choices?.[0]?.message?.content ?? "";
  const cleaned = stripMarkdownFences(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw Object.assign(new Error("JSON parse failed"), { code: "JSON_PARSE_ERROR" });
  }

  const result = lookupWordSchema.safeParse(parsed);
  if (!result.success) {
    throw Object.assign(
      new Error("Schema validation failed"),
      { code: "SCHEMA_VALIDATION_ERROR" }
    );
  }

  // 归一化：新字段 trim/去重/上限；旧 example_en/cn 与 examples 双向补齐
  return normalizeLookupWordResult(result.data);
}

/** 与 /api/lookup-word 一致的服务端兜底上限（防止超长输入放大成本） */
const MAX_INPUT_LENGTH = 80;
/** v0.11：收词时保存的原文上限（与 capture 的 contextExcerpt 同量级） */
const MAX_CONTEXT_LENGTH = 400;

function buildUserMessage(input: string, context: string | null): string {
  if (!context) return `用户输入：${input}\n\n请返回严格 json。`;
  return [
    `用户输入：${input}`,
    "",
    "所在原文（只用于判断该词在此语境下的词性与含义，不要把原文翻译或摘抄进释义）：",
    context,
    "",
    "请返回严格 json。",
  ].join("\n");
}

export async function lookupWord(
  input: string,
  context?: string | null
): Promise<LookupWordResult> {
  // 长度保护：路由层已校验，这里再做一次库级兜底
  if (typeof input !== "string" || input.trim().length === 0) {
    throw Object.assign(new Error("Invalid input"), { code: "INVALID_INPUT" });
  }
  const trimmed = input.trim();
  if (trimmed.length > MAX_INPUT_LENGTH) {
    throw Object.assign(new Error("Input too long"), { code: "INVALID_INPUT" });
  }
  // v0.11：收词原文（可选）——只用于语境判断；超长直接截断，绝不让它放大成本
  const trimmedContext =
    typeof context === "string" && context.trim()
      ? context.trim().slice(0, MAX_CONTEXT_LENGTH)
      : null;

  try {
    return await callDeepSeek(trimmed, trimmedContext);
  } catch (firstErr: unknown) {
    const code = (firstErr as { code?: string }).code;
    // Only retry on parse/validation errors, not on auth/timeout
    if (code === "JSON_PARSE_ERROR" || code === "SCHEMA_VALIDATION_ERROR") {
      return await callDeepSeek(trimmed, trimmedContext);
    }
    throw firstErr;
  }
}
