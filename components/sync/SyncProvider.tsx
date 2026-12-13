"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { startSyncEngine, stopSyncEngine } from "@/lib/sync/engine";

interface SyncProviderProps {
  children: React.ReactNode;
}

/**
 * 应用级同步启动器：挂在根布局里，负责 start/stop 同步引擎。
 * 登录页不启动（未登录时 /api/sync/* 只会 401）；登录后路由变化会重新启动。
 * 引擎自己有并发保护与错误降级，这里不渲染任何 UI。
 */
export function SyncProvider({ children }: SyncProviderProps) {
  const pathname = usePathname();
  const disabled = pathname === "/login";

  useEffect(() => {
    if (disabled) return;
    startSyncEngine();
    return () => {
      stopSyncEngine();
    };
  }, [disabled]);

  return <>{children}</>;
}
