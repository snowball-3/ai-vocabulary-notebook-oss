"use client";

import { useSyncExternalStore } from "react";
import { SYNC_APPLIED_EVENT } from "@/lib/sync/types";

/**
 * 后台同步拉到新数据后通知页面刷新。
 *
 * 引擎 apply 成功后 dispatch `vocab:sync-applied` 事件；
 * 这里把它折算成一个递增计数，页面把它放进加载 effect 的依赖里即可
 * （不需要整页 reload，也不会在 SSR 阶段读 window）。
 */

let appliedTicket = 0;
const listeners = new Set<() => void>();
let listening = false;

function handleApplied(): void {
  appliedTicket += 1;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

function ensureWindowListener(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener(SYNC_APPLIED_EVENT, handleApplied);
}

function subscribe(onStoreChange: () => void): () => void {
  ensureWindowListener();
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

function getSnapshot(): number {
  return appliedTicket;
}

function getServerSnapshot(): number {
  return 0;
}

/** 返回「同步应用次数」计数：同步拉到新数据时自增，可直接作为 effect 依赖 */
export function useSyncApplied(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
