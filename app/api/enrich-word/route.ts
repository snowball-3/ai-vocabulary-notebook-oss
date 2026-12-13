import { NextRequest, NextResponse } from "next/server";
import {
  EnrichWordError,
  generateWordEnrichment,
  parseEnrichWordRequest,
  type EnrichWordErrorCode,
  type EnrichWordResult,
} from "@/lib/enrich-word-server";
import { guardApiRequest } from "@/lib/server/api-guard";
import { AI_CACHE_VERSION, cacheKey, withAiCache } from "@/lib/server/ai-cache";

/** 错误码 → HTTP 状态（与 /api/lookup-word 风格一致） */
const ERROR_STATUS: Record<EnrichWordErrorCode, number> = {
  INVALID_INPUT: 400,
  MISSING_API_KEY: 500,
  DEEPSEEK_TIMEOUT: 504,
  DEEPSEEK_ERROR: 502,
  JSON_PARSE_ERROR: 502,
  SCHEMA_VALIDATION_ERROR: 502,
};

/** 面向用户的中文提示：不泄露 Key、上游响应、内部堆栈 */
const ERROR_MESSAGES: Record<EnrichWordErrorCode, string> = {
  INVALID_INPUT: "词条参数不合法：请提交 word 与 meaningCn 后重试",
  MISSING_API_KEY:
    "服务端未配置 AI Key（DEEPSEEK_API_KEY），请配置后重启服务再试",
  DEEPSEEK_TIMEOUT: "AI 补全超时（30 秒），请稍后重试",
  DEEPSEEK_ERROR: "AI 服务暂时不可用，请稍后重试",
  JSON_PARSE_ERROR: "AI 返回内容无法解析，请重试",
  SCHEMA_VALIDATION_ERROR: "AI 返回内容不符合要求，请重试",
};

function jsonError(code: EnrichWordErrorCode, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function isErrorCode(value: unknown): value is EnrichWordErrorCode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(ERROR_STATUS, value)
  );
}

export async function POST(req: NextRequest) {
  // 同源校验 + 限流（30 次/分钟/IP）
  const guarded = guardApiRequest(req, {
    bucket: "enrich-word",
    limit: 30,
    windowMs: 60 * 1000,
  });
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("INVALID_INPUT", "请求体不是有效的 JSON", 400);
  }

  const parsed = parseEnrichWordRequest(body);
  if (!parsed.ok) {
    return jsonError("INVALID_INPUT", parsed.message, 400);
  }

  try {
    const input = {
      word: parsed.value.word,
      meaningCn: parsed.value.meaningCn,
      phonetic: parsed.value.phonetic || undefined,
      partOfSpeech: parsed.value.partOfSpeech || undefined,
      context: parsed.value.context || undefined,
    };
    // v0.11：入参全量参与 key（释义不同 = 补全要求不同）；命中缓存不再调模型
    const key = cacheKey([
      AI_CACHE_VERSION,
      "enrich",
      input.word,
      input.meaningCn,
      input.phonetic,
      input.partOfSpeech,
      input.context,
    ]);
    const { value, cached } = await withAiCache<EnrichWordResult>("enrich", key, () =>
      generateWordEnrichment(input)
    );
    return NextResponse.json(value, {
      headers: { "X-AI-Cache": cached ? "hit" : "miss" },
    });
  } catch (error: unknown) {
    const code: EnrichWordErrorCode =
      error instanceof EnrichWordError && isErrorCode(error.code)
        ? error.code
        : "DEEPSEEK_ERROR";
    return jsonError(code, ERROR_MESSAGES[code], ERROR_STATUS[code]);
  }
}
