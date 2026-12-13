"use client";

import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function getSnapshot(): boolean {
  return navigator.onLine;
}

function getServerSnapshot(): boolean {
  // 服务端渲染时默认按在线处理，客户端 hydration 后立即校正
  return true;
}

/**
 * 订阅浏览器在线/离线状态。
 *
 * 用 useSyncExternalStore 而不是 useEffect + setState，避免
 * react-hooks/set-state-in-effect，也避免首帧闪烁。
 */
export function useIsOnline(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
