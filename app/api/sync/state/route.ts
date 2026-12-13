import { NextRequest, NextResponse } from "next/server";
import { guardApiRequest } from "@/lib/server/api-guard";
import { SyncStoreError, readSyncState } from "@/lib/server/sync-store";
import type { SyncPullResponse } from "@/lib/sync/types";

/** 同步 API 依赖 Node 文件系统，必须固定 Node.js runtime 且不走缓存 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonError(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * GET /api/sync/state?since=N
 * - since === 服务端 revision → {revision, updatedAt, unchanged:true}（不带数据）
 * - 否则返回全量（words/events/captureInbox/tombstones）
 * 限流 600 次/分钟（客户端轮询 + 多端）。
 */
export async function GET(request: NextRequest) {
  const guarded = guardApiRequest(request, {
    bucket: "sync-state",
    limit: 600,
    windowMs: 60 * 1000,
  });
  if (guarded) return guarded;

  const sinceRaw = request.nextUrl.searchParams.get("since");
  let since: number | null = null;
  if (sinceRaw !== null && sinceRaw.trim() !== "") {
    const parsed = Number(sinceRaw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return jsonError(400, "INVALID_INPUT", "since 必须是非负整数");
    }
    since = Math.trunc(parsed);
  }

  try {
    const state = await readSyncState();
    const unchanged = since !== null && since === state.revision;
    const body: SyncPullResponse = unchanged
      ? {
          revision: state.revision,
          updatedAt: state.updatedAt,
          unchanged: true,
        }
      : {
          revision: state.revision,
          updatedAt: state.updatedAt,
          unchanged: false,
          words: state.words,
          events: state.events,
          captureInbox: state.captureInbox,
          tombstones: state.tombstones,
        };
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error: unknown) {
    if (error instanceof SyncStoreError) {
      // 服务端日志只记 code，不向客户端暴露文件路径
      console.error("[sync] state read failed:", error.code);
      return jsonError(500, "STORE_ERROR", "同步数据暂不可用，请稍后重试");
    }
    console.error(
      "[sync] state unexpected error:",
      error instanceof Error ? error.name : "unknown"
    );
    return jsonError(500, "INTERNAL_ERROR", "同步服务异常，请稍后重试");
  }
}
