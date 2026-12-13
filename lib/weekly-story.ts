import { z } from "zod";
import { stripMarkdownFences } from "@/lib/utils";

/**
 * AI 周报故事（**仅服务端**）。
 *
 * 参考 lib/deepseek.ts 的实现方式：fetch + AbortController 超时 + 错误码 +
 * stripMarkdownFences + zod 校验；额外返回 model 名供调试/展示。
 *
 * 安全注意：错误 message 只保留可读短句，不向上游透出 Key/响应详情；
 * 具体 code → HTTP 状态与中文提示由 app/api/weekly-story/route.ts 统一映射。
 */

export interface WeeklyStoryWordInput {
  word: string;
  meaningCn: string;
}

export interface WeeklyStoryInput {
  words: WeeklyStoryWordInput[];
  /** 例："2026-11-02 ~ 2026-11-08"，可选（仅用于 prompt 语境） */
  weekLabel?: string;
}

export interface WeeklyStoryResult {
  story: string;
  translation: string;
  wordsUsed: string[];
  model: string;
}

export const MIN_STORY_WORDS = 3;
export const MAX_STORY_WORDS = 24;
export const MAX_WORD_LENGTH = 64;
export const MAX_MEANING_LENGTH = 200;
export const MAX_WEEK_LABEL_LENGTH = 64;

const REQUEST_TIMEOUT_MS = 30_000;

export type WeeklyStoryErrorCode =
  | "INVALID_INPUT"
  | "MISSING_API_KEY"
  | "DEEPSEEK_TIMEOUT"
  | "DEEPSEEK_ERROR"
  | "JSON_PARSE_ERROR"
  | "SCHEMA_VALIDATION_ERROR";

export class WeeklyStoryError extends Error {
  readonly code: WeeklyStoryErrorCode;

  constructor(code: WeeklyStoryErrorCode, message: string) {
    super(message);
    this.name = "WeeklyStoryError";
    this.code = code;
  }
}

export interface ParsedWeeklyStoryRequest {
  words: WeeklyStoryWordInput[];
  weekLabel: string;
}

export type ParseWeeklyStoryRequestResult =
  | { ok: true; value: ParsedWeeklyStoryRequest }
  | { ok: false; message: string };

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * 校验并清洗 API 请求体（route 与 generateWeeklyStory 共用）。
 * 长度限制按「trim 后」的字符数计算，避免仅空格绕过。
 */
export function parseWeeklyStoryRequest(
  raw: unknown
): ParseWeeklyStoryRequestResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }
  const record = raw as Record<string, unknown>;

  if (!Array.isArray(record.words)) {
    return { ok: false, message: "words 必须是数组" };
  }
  if (
    record.words.length < MIN_STORY_WORDS ||
    record.words.length > MAX_STORY_WORDS
  ) {
    return {
      ok: false,
      message: `words 需要 ${MIN_STORY_WORDS}–${MAX_STORY_WORDS} 个词条`,
    };
  }

  const words: WeeklyStoryWordInput[] = [];
  for (const entry of record.words) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return { ok: false, message: "words 每一项必须是对象" };
    }
    const item = entry as Record<string, unknown>;
    const word = typeof item.word === "string" ? collapseWhitespace(item.word) : "";
    const meaningCn =
      typeof item.meaningCn === "string" ? collapseWhitespace(item.meaningCn) : "";
    if (!word || word.length > MAX_WORD_LENGTH) {
      return {
        ok: false,
        message: `每个 word 长度需为 1–${MAX_WORD_LENGTH} 字符`,
      };
    }
    if (!meaningCn || meaningCn.length > MAX_MEANING_LENGTH) {
      return {
        ok: false,
        message: `每个 meaningCn 长度需为 1–${MAX_MEANING_LENGTH} 字符`,
      };
    }
    words.push({ word, meaningCn });
  }

  let weekLabel = "";
  if (record.weekLabel !== undefined && record.weekLabel !== null) {
    if (typeof record.weekLabel !== "string") {
      return { ok: false, message: "weekLabel 必须是字符串" };
    }
    weekLabel = collapseWhitespace(record.weekLabel);
    if (weekLabel.length > MAX_WEEK_LABEL_LENGTH) {
      return { ok: false, message: `weekLabel 不能超过 ${MAX_WEEK_LABEL_LENGTH} 字符` };
    }
  }

  return { ok: true, value: { words, weekLabel } };
}

const SYSTEM_PROMPT = `你是一位英语写作老师。请根据用户给出的本周生词，写一段连贯、自然、适合中级英语学习者的小故事，并返回严格 json（不要 Markdown、不要解释文本）。

要求：
1. story：80–140 个英文单词，句子简单自然，尽量用上给定生词（可使用合理词形变化），故事要有完整起承转合。
2. translation：用中文概括故事大意（2–4 句）。
3. wordsUsed：故事里实际用到的生词数组（只填给定列表里的词，按原样返回）。
4. 不要编造生词的含义；不确定时选择不写。

必须返回如下 json 结构：
{
  "story": "",
  "translation": "",
  "wordsUsed": []
}`;

const modelOutputSchema = z.object({
  story: z.string().min(1),
  translation: z.string().min(1),
  wordsUsed: z.array(z.string()).default([]),
});

function buildUserPrompt(words: WeeklyStoryWordInput[], weekLabel: string): string {
  const list = words
    .map((item) => `- ${item.word}（${item.meaningCn}）`)
    .join("\n");
  const label = weekLabel ? `（${weekLabel}）` : "";
  return `本周${label}的生词：\n${list}\n\n请用这些词写一段小故事，并返回严格 json。`;
}

type ChatCompletionResponse = {
  choices?: Array<{ message?: { content?: unknown } }>;
};

/**
 * 调一次 DeepSeek；解析失败/校验失败会抛可识别 code，由上层决定是否重试。
 */
async function requestWeeklyStory(
  words: WeeklyStoryWordInput[],
  weekLabel: string
): Promise<WeeklyStoryResult> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  const baseUrl = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
  const model = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";

  if (!apiKey) {
    throw new WeeklyStoryError("MISSING_API_KEY", "Missing API key");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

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
          { role: "user", content: buildUserPrompt(words, weekLabel) },
        ],
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    });
  } catch (error: unknown) {
    const aborted =
      typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "AbortError";
    if (aborted) {
      throw new WeeklyStoryError("DEEPSEEK_TIMEOUT", "DeepSeek timeout");
    }
    throw new WeeklyStoryError("DEEPSEEK_ERROR", "DeepSeek request failed");
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    // 不把上游状态码/文本透出给客户端，只保留内部可读 code
    throw new WeeklyStoryError("DEEPSEEK_ERROR", `DeepSeek error: ${response.status}`);
  }

  let payload: ChatCompletionResponse;
  try {
    payload = (await response.json()) as ChatCompletionResponse;
  } catch {
    throw new WeeklyStoryError("DEEPSEEK_ERROR", "DeepSeek response is not JSON");
  }

  const raw = payload.choices?.[0]?.message?.content;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new WeeklyStoryError("JSON_PARSE_ERROR", "Empty model output");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripMarkdownFences(raw));
  } catch {
    throw new WeeklyStoryError("JSON_PARSE_ERROR", "JSON parse failed");
  }

  const validated = modelOutputSchema.safeParse(parsed);
  if (!validated.success) {
    throw new WeeklyStoryError("SCHEMA_VALIDATION_ERROR", "Schema validation failed");
  }

  const story = validated.data.story.trim();
  const translation = validated.data.translation.trim();
  const wordCount = story.split(/\s+/).filter(Boolean).length;
  // prompt 要求 80–140 词；这里留出宽松余量，只拦截明显异常的输出
  if (wordCount < 40 || wordCount > 260) {
    throw new WeeklyStoryError(
      "SCHEMA_VALIDATION_ERROR",
      `Story length out of range: ${wordCount}`
    );
  }

  const wordsUsed = Array.from(
    new Set(
      validated.data.wordsUsed
        .map((item) => collapseWhitespace(item))
        .filter((item) => item.length > 0 && item.length <= MAX_WORD_LENGTH)
    )
  ).slice(0, MAX_STORY_WORDS);

  return { story, translation, wordsUsed, model };
}

/**
 * 生成"本周词故事"。
 * 解析/校验失败会重试一次（与 lib/deepseek.ts 的 lookupWord 行为一致），
 * 超时/鉴权错误不重试，避免用户等待翻倍。
 */
export async function generateWeeklyStory(
  input: WeeklyStoryInput
): Promise<WeeklyStoryResult> {
  const parsed = parseWeeklyStoryRequest(input);
  if (!parsed.ok) {
    throw new WeeklyStoryError("INVALID_INPUT", parsed.message);
  }

  try {
    return await requestWeeklyStory(parsed.value.words, parsed.value.weekLabel);
  } catch (firstError: unknown) {
    const code =
      firstError instanceof WeeklyStoryError ? firstError.code : undefined;
    if (code === "JSON_PARSE_ERROR" || code === "SCHEMA_VALIDATION_ERROR") {
      return await requestWeeklyStory(
        parsed.value.words,
        parsed.value.weekLabel
      );
    }
    throw firstError;
  }
}
