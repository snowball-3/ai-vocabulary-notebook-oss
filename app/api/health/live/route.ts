import { NextResponse } from "next/server";

/** 健康检查必须始终动态执行，不允许被静态缓存 */
export const dynamic = "force-dynamic";

/**
 * 存活探针：不访问外部依赖、不读数据库、不泄露配置。
 * 仅返回进程是否活着（uptime 秒数），供部署平台/监控使用。
 */
export async function GET() {
  return NextResponse.json(
    { ok: true, uptime: Math.round(process.uptime()) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
