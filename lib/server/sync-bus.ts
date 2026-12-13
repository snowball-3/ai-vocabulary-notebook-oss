/**
 * 同步广播总线（进程内，SSE 用）。
 *
 * 用 globalThis 单例：Next 的路由模块在不同 bundle/chunk 中可能被多次实例化，
 * 只有绑定到 globalThis 才能保证 push 与 SSE 路由共享同一个订阅集合。
 * 订阅/广播都是同步非阻塞的（只入队 SSE chunk），不持有锁。
 */

export interface SyncRevisionEvent {
  revision: number;
  updatedAt: string;
}

export type SyncRevisionListener = (event: SyncRevisionEvent) => void;

const GLOBAL_BUS_KEY = "__aiVocabularySyncBus";

interface SyncBusGlobal {
  [GLOBAL_BUS_KEY]?: Set<SyncRevisionListener>;
}

function getGlobalRef(): SyncBusGlobal {
  return globalThis as unknown as SyncBusGlobal;
}

function listeners(): Set<SyncRevisionListener> {
  const globalRef = getGlobalRef();
  let set = globalRef[GLOBAL_BUS_KEY];
  if (!set) {
    set = new Set<SyncRevisionListener>();
    globalRef[GLOBAL_BUS_KEY] = set;
  }
  return set;
}

/**
 * 订阅 revision 变化，返回取消订阅函数。
 * listener 抛错会被隔离，不会影响其他订阅者或 push 请求。
 */
export function subscribe(listener: SyncRevisionListener): () => void {
  const set = listeners();
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function unsubscribe(listener: SyncRevisionListener): void {
  listeners().delete(listener);
}

export function publish(event: SyncRevisionEvent): void {
  for (const listener of Array.from(listeners())) {
    try {
      listener(event);
    } catch {
      // 单个 SSE 客户端异常不应影响其他客户端/写入
    }
  }
}

/** 当前订阅数（调试/测试用；SSE 断开后必须归还 0） */
export function getSubscriberCount(): number {
  return listeners().size;
}
