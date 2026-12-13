import { NextRequest, NextResponse } from "next/server";
import { guardApiRequest } from "@/lib/server/api-guard";
import { publish } from "@/lib/server/sync-bus";
import {
  checkSyncStateLimits,
  mergeSyncPush,
  validateSyncPushRequest,
  type SyncCapacityIssue,
} from "@/lib/server/sync-merge";
import { SyncStoreError, updateSyncState } from "@/lib/server/sync-store";
import type { SyncPushResponse, SyncState } from "@/lib/sync/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 单次 push 请求体上限：25MB */
const MAX_PUSH_BYTES = 25 * 1024 * 1024;

class SyncCapacityError extends Error {
  readonly issue: SyncCapacityIssue;

  constructor(issue: SyncCapacityIssue) {
    super("Sync capacity exceeded");
    this.name = "SyncCapacityError";
    this.issue = issue;
  }
}

function jsonError(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

function payloadTooLarge() {
  return jsonError(413, "PAYLOAD_TOO_LARGE", "同步请求体超过 25MB 上限");
}

/**
 * POST /api/sync/push
 * - 同源校验 + 限流 120 次/分钟；
 * - 25MB 请求体上限；
 * - 校验失败 400（整请求不写）；超容量 413；存储错误 500（不泄露路径）；
 * - 合并后只有真实变化才 revision+1、持久化并广播 SSE。
 */
export async function POST(request: NextRequest) {
  const guarded = guardApiRequest(request, {
    bucket: "sync-push",
    limit: 120,
    windowMs: 60 * 1000,
  });
  if (guarded) return guarded;

  const contentLength = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > MAX_PUSH_BYTES) {
    return payloadTooLarge();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "INVALID_INPUT", "请求体不是有效的 JSON");
  }

  // 没有 Content-Length（chunked）时按序列化字节数兜底
  let serializedBytes = 0;
  try {
    serializedBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
  } catch {
    return jsonError(400, "INVALID_INPUT", "请求体无法序列化");
  }
  if (serializedBytes > MAX_PUSH_BYTES) {
    return payloadTooLarge();
  }

  const validated = validateSyncPushRequest(body);
  if (!validated.ok) {
    return validated.tooLarge
      ? jsonError(413, "PAYLOAD_TOO_LARGE", validated.message)
      : jsonError(400, "INVALID_INPUT", validated.message);
  }

  try {
    const outcome = await updateSyncState((current) => {
      const merged = mergeSyncPush(current, validated.value);
      if (!merged.changed) {
        return { next: current, result: merged, changed: false };
      }

      const capacityIssue = checkSyncStateLimits(merged);
      if (capacityIssue) throw new SyncCapacityError(capacityIssue);

      const next: SyncState = {
        ...current,
        words: merged.words,
        events: merged.events,
        captureInbox: merged.captureInbox,
        tombstones: merged.tombstones,
      };
      return { next, result: merged, changed: true };
    });

    if (outcome.changed) {
      // 持久化成功后才广播，避免 SSE 客户端拉到旧状态
      publish({ revision: outcome.revision, updatedAt: outcome.updatedAt });
    }

    const response: SyncPushResponse = {
      revision: outcome.revision,
      changed: outcome.changed,
      idMap: outcome.result.idMap,
      serverTime: new Date().toISOString(),
    };
    return NextResponse.json(response, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error: unknown) {
    if (error instanceof SyncCapacityError) {
      console.error("[sync] push capacity exceeded:", error.issue.resource);
      return jsonError(413, "CAPACITY_EXCEEDED", "服务端词库容量已达上限");
    }
    if (error instanceof SyncStoreError) {
      console.error("[sync] push store error:", error.code);
      return jsonError(500, "STORE_ERROR", "同步数据暂不可用，请稍后重试");
    }
    console.error(
      "[sync] push unexpected error:",
      error instanceof Error ? error.name : "unknown"
    );
    return jsonError(500, "INTERNAL_ERROR", "同步失败，请稍后重试");
  }
}
