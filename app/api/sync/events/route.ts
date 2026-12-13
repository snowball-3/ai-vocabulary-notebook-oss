import { NextRequest, NextResponse } from "next/server";
import { subscribe, type SyncRevisionEvent } from "@/lib/server/sync-bus";

/** SSE 需要 Node.js runtime（与 proxy 一致），且不能被静态化/缓存 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 心跳间隔：25s（短于常见反代 60s 空闲超时） */
const HEARTBEAT_INTERVAL_MS = 25_000;

function formatEvent(event: SyncRevisionEvent): string {
  return `event: revision\ndata: ${JSON.stringify({
    revision: event.revision,
    updatedAt: event.updatedAt,
  })}\n\n`;
}

/**
 * GET /api/sync/events —— 服务端 revision 变化推送（SSE）。
 *
 * - 每条消息：`event: revision` + `data: {"revision":N,"updatedAt":"..."}`
 * - 25s 一条 `: heartbeat` 注释防止中间层断开
 * - 客户端断开/流关闭时清理订阅与定时器（不阻塞其他路由）
 * - push 路由持久化成功后 publish，仅广播不读盘
 */
export async function GET(request: NextRequest) {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeat !== null) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (unsubscribe !== null) {
      unsubscribe();
      unsubscribe = null;
    }
  };

  // 客户端断开（含浏览器关闭/网络中断）时释放
  if (request.signal) {
    request.signal.addEventListener("abort", cleanup, { once: true });
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // 客户端已断开：清理订阅，避免向死流写入
          cleanup();
        }
      };

      // EventSource 重连间隔 + 连接确认（注释行不会被客户端 onmessage 收到）
      send("retry: 4000\n\n");
      send(": connected\n\n");

      unsubscribe = subscribe((event) => {
        send(formatEvent(event));
      });

      heartbeat = setInterval(() => {
        send(": heartbeat\n\n");
      }, HEARTBEAT_INTERVAL_MS);
      // 定时器不应阻止进程退出（Node）
      try {
        (heartbeat as unknown as { unref?: () => void }).unref?.();
      } catch {
        // 非 Node 环境忽略
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx：关闭代理缓冲，否则事件会被攒着不发
      "X-Accel-Buffering": "no",
    },
  });
}
