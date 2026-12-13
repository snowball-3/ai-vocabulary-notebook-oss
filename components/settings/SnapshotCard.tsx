"use client";

import { useEffect, useState } from "react";
import { storage } from "@/lib/storage/indexeddb";
import type { BackupSnapshot } from "@/lib/storage/index";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";
import { formatDateTime, snapshotLabelText } from "./helpers";

type ConfirmAction = { type: "restore" | "delete"; id: string };

function sortSnapshots(list: BackupSnapshot[]): BackupSnapshot[] {
  return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

interface SnapshotCardProps {
  /** 父级在导入等操作后自增，用于刷新快照列表 */
  refreshKey?: number;
}

export function SnapshotCard({ refreshKey = 0 }: SnapshotCardProps) {
  const [snapshots, setSnapshots] = useState<BackupSnapshot[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  useEffect(() => {
    let cancelled = false;
    storage
      .getSnapshots()
      .then((list) => {
        if (cancelled) return;
        setSnapshots(sortSnapshots(list));
        setLoadError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setSnapshots(null);
        setLoadError("快照加载失败，请重试");
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey, reloadKey]);

  async function handleCreate() {
    setCreating(true);
    try {
      await storage.createSnapshot("manual");
      showToast("已创建手动快照", "success");
      setReloadKey((key) => key + 1);
    } catch {
      showToast("创建快照失败，请重试", "error");
    } finally {
      setCreating(false);
    }
  }

  async function handleRestore(id: string) {
    setBusyId(id);
    try {
      const { restored } = await storage.restoreSnapshot(id);
      showToast(`已恢复 ${restored} 个词条`, "success");
      setConfirmAction(null);
      setReloadKey((key) => key + 1);
    } catch {
      showToast("恢复失败，请重试", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      await storage.deleteSnapshot(id);
      showToast("快照已删除", "success");
      setConfirmAction(null);
      setReloadKey((key) => key + 1);
    } catch {
      showToast("删除快照失败，请重试", "error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <SettingsCard
      title="快照"
      description="导入 / 恢复前会自动创建快照；最多保留最近 5 份，超出自动删除最旧的一份"
      icon="refresh"
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button onClick={handleCreate} disabled={creating} className="btn-secondary py-1.5 text-sm">
          <Icon name="plus" size={15} />
          {creating ? "创建中..." : "创建手动快照"}
        </button>
        {snapshots && snapshots.length > 0 && (
          <span className="text-xs text-ink-faint">共 {snapshots.length} 份</span>
        )}
      </div>

      {loadError ? (
        <div className="rounded-lg border border-clay/30 bg-clay-soft p-3 text-sm text-clay">
          <p className="mb-2">{loadError}</p>
          <button
            onClick={() => {
              setLoadError(null);
              setSnapshots(null);
              setReloadKey((key) => key + 1);
            }}
            className="text-xs font-medium text-clay underline underline-offset-2 hover:opacity-80"
          >
            重新加载
          </button>
        </div>
      ) : snapshots === null ? (
        <p className="text-xs text-ink-faint">加载中…</p>
      ) : snapshots.length === 0 ? (
        <div className="rounded-lg border border-line bg-paper/60 p-3 text-xs leading-relaxed text-ink-faint">
          还没有快照。手动创建，或直接导入 / 恢复时自动生成。
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {snapshots.map((snapshot) => {
            const action = confirmAction?.id === snapshot.id ? confirmAction : null;
            const isBusy = busyId === snapshot.id;
            return (
              <li key={snapshot.id} className="py-2.5 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-ink">
                      <span className="truncate">{snapshotLabelText(snapshot.label)}</span>
                      <span className="badge-ok">{snapshot.wordCount} 条</span>
                    </p>
                    <p className="text-xs text-ink-faint">{formatDateTime(snapshot.createdAt)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      onClick={() =>
                        setConfirmAction(
                          action?.type === "restore" ? null : { type: "restore", id: snapshot.id }
                        )
                      }
                      disabled={isBusy}
                      className="px-1 py-0.5 text-xs font-medium text-forest hover:underline disabled:opacity-40"
                    >
                      恢复
                    </button>
                    <button
                      onClick={() =>
                        setConfirmAction(
                          action?.type === "delete" ? null : { type: "delete", id: snapshot.id }
                        )
                      }
                      disabled={isBusy}
                      className="px-1 py-0.5 text-xs font-medium text-clay hover:underline disabled:opacity-40"
                    >
                      删除
                    </button>
                  </div>
                </div>

                {action && (
                  <div
                    className={`mt-2 rounded-lg border p-2.5 text-xs ${
                      action.type === "restore"
                        ? "border-amber/30 bg-amber-soft/60 text-ink-soft"
                        : "border-clay/30 bg-clay-soft text-clay"
                    }`}
                  >
                    {action.type === "restore" ? (
                      <>
                        <p className="leading-relaxed">
                          恢复会用该快照（{snapshot.wordCount} 条）覆盖当前词库，当前状态会先自动备份成一份新快照。
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            onClick={() => handleRestore(snapshot.id)}
                            disabled={isBusy}
                            className="btn-primary px-3 py-1 text-xs"
                          >
                            {isBusy ? "恢复中..." : "确认恢复"}
                          </button>
                          <button
                            onClick={() => setConfirmAction(null)}
                            disabled={isBusy}
                            className="btn-secondary px-3 py-1 text-xs"
                          >
                            取消
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="leading-relaxed">删除后无法恢复，确定删除这份快照？</p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            onClick={() => handleDelete(snapshot.id)}
                            disabled={isBusy}
                            className="rounded-lg border border-clay/40 px-3 py-1 text-xs font-medium text-clay transition-colors hover:bg-clay-soft disabled:opacity-40"
                          >
                            {isBusy ? "删除中..." : "确认删除"}
                          </button>
                          <button
                            onClick={() => setConfirmAction(null)}
                            disabled={isBusy}
                            className="btn-secondary px-3 py-1 text-xs"
                          >
                            取消
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SettingsCard>
  );
}
