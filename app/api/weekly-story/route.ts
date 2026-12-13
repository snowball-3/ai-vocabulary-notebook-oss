import { NextRequest, NextResponse } from "next/server";
import {
  generateWeeklyStory,
  parseWeeklyStoryRequest,
  WeeklyStoryError,
  type WeeklyStoryErrorCode,
} from "@/lib/weekly-story";
import { guardApiRequest } from "@/lib/server/api-guard";

/** 错误码 → HTTP 状态（契约见 docs/2026-11-07-第三批趣味与首页分页-实现计划.md §3.2） */
const ERROR_STATUS: Record<WeeklyStoryErrorCode, number> = {
  INVALID_INPUT: 400,
  MISSING_API_KEY: 500,
  DEEPSEEK_TIMEOUT: 504,
  DEEPSEEK_ERROR: 502,
  JSON_PARSE_ERROR: 502,
  SCHEMA_VALIDATION_ERROR: 502,
};

/** 面向用户的中文提示：不泄露 Key、上游响应、内部堆栈 */
const ERROR_MESSAGES: Record<WeeklyStoryErrorCode, string> = {
  INVALID_INPUT: "词条参数不合法：请提交 3–24 个词条后重试",
  MISSING_API_KEY:
    "服务端未配置 AI Key（DEEPSEEK_API_KEY），请配置后重启服务再试",
  DEEPSEEK_TIMEOUT: "AI 生成超时（30 秒），请稍后重试",
  DEEPSEEK_ERROR: "AI 服务暂时不可用，请稍后重试",
  JSON_PARSE_ERROR: "AI 返回内容无法解析，请重试",
  SCHEMA_VALIDATION_ERROR: "AI 返回内容不符合要求，请重试",
};

function jsonError(code: WeeklyStoryErrorCode, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function isErrorCode(value: unknown): value is WeeklyStoryErrorCode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(ERROR_STATUS, value)
  );
}

export async function POST(req: NextRequest) {
  // 同源校验 + 限流（6 次/分钟/IP，AI 成本较高）
  const guarded = guardApiRequest(req, {
    bucket: "weekly-story",
    limit: 6,
    windowMs: 60 * 1000,
  });
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("INVALID_INPUT", "请求体不是有效的 JSON", 400);
  }

  const parsed = parseWeeklyStoryRequest(body);
  if (!parsed.ok) {
    return jsonError("INVALID_INPUT", parsed.message, 400);
  }

  try {
    const result = await generateWeeklyStory({
      words: parsed.value.words,
      weekLabel: parsed.value.weekLabel,
    });
    return NextResponse.json(result);
  } catch (error: unknown) {
    const code: WeeklyStoryErrorCode =
      error instanceof WeeklyStoryError && isErrorCode(error.code)
        ? error.code
        : "DEEPSEEK_ERROR";
    return jsonError(code, ERROR_MESSAGES[code], ERROR_STATUS[code]);
  }
}
