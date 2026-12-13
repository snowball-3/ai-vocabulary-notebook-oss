"use client";

import { useSyncExternalStore } from "react";
import type { SyncStatus } from "@/lib/sync/types";

/**
 * 同步状态 store：引擎写入，设置页 / 任意组件通过 useSyncStatus() 订阅。
 * 用 useSyncExternalStore 而不是 React state，避免把状态提升到 Provider 造成多余渲染。
 */

const SERVER_STATUS: SyncStatus = {
  state: "idle",
  revision: null,
  lastSyncedAt: null,
  error: null,
  pending: false,
  lastApplied: 0,
};

const INITIAL_STATUS: SyncStatus = SERVER_STATUS;

let current: SyncStatus = INITIAL_STATUS;
const listeners = new Set<() => void>();

export function getSyncStatus(): SyncStatus {
  return current;
}

export function getServerSyncStatus(): SyncStatus {
  return SERVER_STATUS;
}

export function setSyncStatus(patch: Partial<SyncStatus>): void {
  const next = { ...current, ...patch };
  if (
    next.state === current.state &&
    next.revision === current.revision &&
    next.lastSyncedAt === current.lastSyncedAt &&
    next.error === current.error &&
    next.pending === current.pending &&
    next.lastApplied === current.lastApplied
  ) {
    return;
  }
  current = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 单个订阅者异常不影响其它订阅者
    }
  }
}

export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getServerSyncStatus);
}
