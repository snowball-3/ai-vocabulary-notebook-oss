import type { CaptureItem, ReviewEvent, WordEntry } from "@/lib/types";
import type {
  LocalSyncSnapshot,
  SyncState,
  SyncTombstone,
} from "@/lib/sync/types";

/**
 * 同步合并计划（纯函数，便于测试与在单事务里执行）。
 *
 * 冲突规则（与服务端一致）：
 * - 词条按 normalizedWord 对齐，updatedAt 新者胜（LWW）；
 * - 删除用墓碑：墓碑 deletedAt 新于本地词条 updatedAt 才真正删除；
 * - 复习事件 append-only：按 id 去重，同 id 取 reviewedAt 新者；
 * - 收词箱按 id，updatedAt 新者胜；
 * - idMap（本地 id → 服务端 canonical id）会把本地词条/事件/收词箱里的引用一起改写。
 */

export const EMPTY_SYNC_STATE: SyncState = {
  revision: 0,
  updatedAt: new Date(0).toISOString(),
  words: [],
  events: [],
  captureInbox: [],
  tombstones: [],
};

export interface SyncApplyPlan {
  /** 需要 upsert 的词条（含 id 重映射后的本地词条） */
  words: WordEntry[];
  /** 需要删除的词条 id */
  wordIdsToDelete: string[];
  /** 需要 upsert 的复习事件 */
  events: ReviewEvent[];
  /** 需要 upsert 的收词箱条目 */
  captureInbox: CaptureItem[];
  /** 需要写入的墓碑 */
  tombstones: SyncTombstone[];
}

function timeOf(iso: string | null | undefined): number {
  if (!iso) return 0;
  const time = new Date(iso).getTime();
  return Number.isFinite(time) ? time : 0;
}

export function planSyncApply(
  local: LocalSyncSnapshot,
  remote: SyncState,
  idMap: Record<string, string> = {}
): SyncApplyPlan {
  const localWordsByNormalized = new Map<string, WordEntry>();
  const localWordsById = new Map<string, WordEntry>();
  for (const word of local.words) {
    localWordsByNormalized.set(word.normalizedWord, word);
    localWordsById.set(word.id, word);
  }
  const localEventsById = new Map<string, ReviewEvent>();
  for (const event of local.events) localEventsById.set(event.id, event);
  const localCaptureById = new Map<string, CaptureItem>();
  for (const item of local.captureInbox) localCaptureById.set(item.id, item);

  // ── 1) 构建 id 重映射：push 返回的 idMap + 拉取时同词不同 id 的冲突 ──
  const rawRemap = new Map<string, string>();
  for (const [from, to] of Object.entries(idMap)) {
    if (from && to && from !== to) rawRemap.set(from, to);
  }
  for (const remoteWord of remote.words) {
    const localWord = localWordsByNormalized.get(remoteWord.normalizedWord);
    if (
      localWord &&
      localWord.id !== remoteWord.id &&
      timeOf(remoteWord.updatedAt) > timeOf(localWord.updatedAt)
    ) {
      rawRemap.set(localWord.id, remoteWord.id);
    }
  }
  const resolveId = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (rawRemap.has(current) && !seen.has(current)) {
      seen.add(current);
      current = rawRemap.get(current) as string;
    }
    return current;
  };

  const wordsPlanned = new Map<string, WordEntry>();
  const wordIdsToDelete = new Set<string>();
  const eventsPlanned = new Map<string, ReviewEvent>();
  const capturePlanned = new Map<string, CaptureItem>();
  const tombstonesPlanned = new Map<string, SyncTombstone>();

  // ── 2) 本地词条 id 改写（目标 id 已被别的本地词条占用时保留目标） ──
  for (const word of local.words) {
    const targetId = resolveId(word.id);
    if (targetId === word.id) continue;
    wordIdsToDelete.add(word.id);
    if (localWordsById.has(targetId)) continue;
    wordsPlanned.set(word.normalizedWord, { ...word, id: targetId });
  }
  for (const event of local.events) {
    const targetId = resolveId(event.wordId);
    if (targetId !== event.wordId) {
      eventsPlanned.set(event.id, { ...event, wordId: targetId });
    }
  }
  for (const item of local.captureInbox) {
    if (!item.wordId) continue;
    const targetId = resolveId(item.wordId);
    if (targetId !== item.wordId) {
      capturePlanned.set(item.id, { ...item, wordId: targetId });
    }
  }

  // ── 3) 远程墓碑：与服务端一致，deletedAt ≥ word.updatedAt 时删词；
  //        只有本地词条严格更新（updatedAt > deletedAt）才保留（复活） ──
  for (const tombstone of remote.tombstones) {
    const localWord = localWordsByNormalized.get(tombstone.normalizedWord);
    if (localWord && timeOf(localWord.updatedAt) > timeOf(tombstone.deletedAt)) {
      continue;
    }
    if (localWord) {
      wordIdsToDelete.add(localWord.id);
      wordsPlanned.delete(tombstone.normalizedWord);
    }
    tombstonesPlanned.set(tombstone.normalizedWord, tombstone);
  }

  // ── 4) 远程词条（LWW） ──
  for (const remoteWord of remote.words) {
    const localWord = localWordsByNormalized.get(remoteWord.normalizedWord);
    const remoteWins = !localWord || timeOf(remoteWord.updatedAt) > timeOf(localWord.updatedAt);
    if (!remoteWins) continue;
    if (localWord && localWord.id !== remoteWord.id) wordIdsToDelete.add(localWord.id);
    // 极端脏数据：remote.id 被本地另一个词条占用时，删掉占用者
    const idOwner = localWordsById.get(remoteWord.id);
    if (idOwner && idOwner.normalizedWord !== remoteWord.normalizedWord) {
      wordIdsToDelete.add(remoteWord.id);
    }
    wordsPlanned.set(remoteWord.normalizedWord, remoteWord);
    tombstonesPlanned.delete(remoteWord.normalizedWord);
  }

  // ── 5) 远程复习事件（append-only，按 id 去重） ──
  for (const event of remote.events) {
    const existing = localEventsById.get(event.id);
    if (existing && timeOf(event.reviewedAt) <= timeOf(existing.reviewedAt)) continue;
    eventsPlanned.set(event.id, event);
  }

  // ── 6) 远程收词箱（按 id，updatedAt LWW） ──
  for (const item of remote.captureInbox) {
    const existing = localCaptureById.get(item.id);
    if (existing && timeOf(item.updatedAt) <= timeOf(existing.updatedAt)) continue;
    capturePlanned.set(item.id, item);
  }

  const words = [...wordsPlanned.values()];
  // 写入顺序是「先 delete 再 put」：同一 id 既被删又在计划词条里时，以计划词条为准
  const plannedIds = new Set(words.map((word) => word.id));

  return {
    words,
    wordIdsToDelete: [...wordIdsToDelete].filter((id) => !plannedIds.has(id)),
    events: [...eventsPlanned.values()],
    captureInbox: [...capturePlanned.values()],
    tombstones: [...tombstonesPlanned.values()],
  };
}

/** 仅应用 id 重映射（push 返回 idMap 后调用），不涉及远程数据合并 */
export function planIdMapApply(
  local: LocalSyncSnapshot,
  idMap: Record<string, string>
): SyncApplyPlan {
  return planSyncApply(local, EMPTY_SYNC_STATE, idMap);
}
