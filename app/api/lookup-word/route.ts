import { NextRequest, NextResponse } from "next/server";
import { lookupWord } from "@/lib/deepseek";
import type { LookupWordResult } from "@/lib/schema";
import { guardApiRequest } from "@/lib/server/api-guard";
import { AI_CACHE_VERSION, cacheKey, withAiCache } from "@/lib/server/ai-cache";

/** 输入长度上限（服务端也需要兜底，防止超长文本放大 AI 成本） */
const MAX_INPUT_LENGTH = 80;
/** v0.11：收词原文上限（只用于语境判断） */
const MAX_CONTEXT_LENGTH = 400;

function invalidInput(message: string) {
  return NextResponse.json(
    { error: { code: "INVALID_INPUT", message } },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  // 同源校验 + 限流（30 次/分钟/IP）
  const guarded = guardApiRequest(req, {
    bucket: "lookup-word",
    limit: 30,
    windowMs: 60 * 1000,
  });
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return invalidInput("Invalid request body");
  }

  const rawInput =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).input
      : undefined;

  if (typeof rawInput !== "string") {
    return invalidInput("Input must be a string");
  }

  const input = rawInput.trim();
  if (!input) {
    return invalidInput("Input is required");
  }
  if (input.length > MAX_INPUT_LENGTH) {
    return invalidInput(`Input too long (max ${MAX_INPUT_LENGTH} characters)`);
  }

  // v0.11：可选的收词原文（语境精析依赖它；缺省时模型不生成语境相关内容）
  const rawContext =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).context
      : undefined;
  if (
    rawContext !== undefined &&
    rawContext !== null &&
    typeof rawContext !== "string"
  ) {
    return invalidInput("context must be a string");
  }
  const context =
    typeof rawContext === "string"
      ? rawContext.trim().slice(0, MAX_CONTEXT_LENGTH)
      : "";

  try {
    // v0.11：同一「词 + 原文」重复查询直接命中进程内缓存（含提示词版本，改 prompt 自动失效）
    const key = cacheKey([AI_CACHE_VERSION, "lookup", input, context]);
    const { value, cached } = await withAiCache<LookupWordResult>("lookup", key, () =>
      lookupWord(input, context)
    );
    return NextResponse.json(value, {
      headers: { "X-AI-Cache": cached ? "hit" : "miss" },
    });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    const code = e.code ?? "DEEPSEEK_ERROR";
    const message = e.message ?? "Unknown error";
    const status =
      code === "MISSING_API_KEY" ? 500 :
      code === "INVALID_INPUT" ? 400 :
      code === "DEEPSEEK_TIMEOUT" ? 504 :
      502;
    return NextResponse.json({ error: { code, message } }, { status });
  }
}
