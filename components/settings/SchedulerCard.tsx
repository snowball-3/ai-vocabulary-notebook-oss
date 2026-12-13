"use client";

import { useState, useSyncExternalStore } from "react";
import {
  DEFAULT_SCHEDULER_MODE,
  getSchedulerMode,
  setSchedulerMode,
} from "@/lib/scheduler";
import type { SchedulerMode } from "@/lib/types";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";
import { noopSubscribe } from "./helpers";

/** 客户端读取调度模式；localStorage 不可用/服务端渲染时回退默认值 */
function readSchedulerMode(): SchedulerMode {
  try {
    return getSchedulerMode();
  } catch {
    return DEFAULT_SCHEDULER_MODE;
  }
}

const getServerSchedulerMode = () => DEFAULT_SCHEDULER_MODE;

const MODE_LABEL: Record<SchedulerMode, string> = {
  fsrs: "FSRS（推荐）",
  ladder: "阶梯兼容",
};

export function SchedulerCard() {
  // localStorage 只能在客户端读取：useSyncExternalStore 避免水合不一致
  const persistedMode = useSyncExternalStore(
    noopSubscribe,
    readSchedulerMode,
    getServerSchedulerMode
  );
  // 在本页切换后立即反映（写入失败时也不至于 UI 不响应）
  const [modeOverride, setModeOverride] = useState<SchedulerMode | null>(null);
  const mode = modeOverride ?? persistedMode;

  function handleSwitch(next: SchedulerMode) {
    if (next === mode) return;
    setSchedulerMode(next);
    setModeOverride(next);
    // setSchedulerMode 契约保证不抛错；若 localStorage 不可用则只在本会话生效，如实提示
    let persisted: SchedulerMode | null = null;
    try {
      persisted = getSchedulerMode();
    } catch {
      persisted = null;
    }
    if (persisted !== next) {
      showToast("已切换（仅本次会话生效：浏览器存储不可用）", "info");
      return;
    }
    showToast(
      next === "fsrs"
        ? "已切换到 FSRS，每个词首次复习时会自动迁移"
        : "已切回阶梯算法，FSRS 状态已保留，可随时切回",
      "success"
    );
  }

  return (
    <SettingsCard
      title="复习算法"
      description="选择复习间隔的计算方式，切换即时生效、无需刷新页面"
      icon="target"
    >
      {/* 当前模式 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-faint">当前模式</span>
        <span className={mode === "fsrs" ? "tag-active" : "tag-default"}>
          {MODE_LABEL[mode]}
        </span>
      </div>

      {/* 两种模式说明 + 切换 */}
      <div className="space-y-2">
        <div
          className={`rounded-lg border p-3 transition-colors ${
            mode === "fsrs"
              ? "border-forest/40 bg-forest-soft/70"
              : "border-line bg-paper/60"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 basis-40">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                FSRS 自适应
                {mode === "fsrs" && (
                  <span className="inline-flex items-center gap-1 text-[0.75rem] font-normal text-forest">
                    <Icon name="check" size={13} />
                    当前
                  </span>
                )}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                按每个词的难度与记忆稳定性自适应安排，目标保留率 90%，最长间隔 365 天；
                越难越早复习、越熟越久，比固定阶梯更贴合你的实际记忆。
              </p>
            </div>
            {mode !== "fsrs" && (
              <button
                onClick={() => handleSwitch("fsrs")}
                className="btn-primary flex-shrink-0 px-3 py-1.5 text-xs"
              >
                切换到 FSRS
              </button>
            )}
          </div>
        </div>

        <div
          className={`rounded-lg border p-3 transition-colors ${
            mode === "ladder"
              ? "border-forest/40 bg-forest-soft/70"
              : "border-line bg-paper/60"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 basis-40">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                阶梯兼容（原算法）
                {mode === "ladder" && (
                  <span className="inline-flex items-center gap-1 text-[0.75rem] font-normal text-forest">
                    <Icon name="check" size={13} />
                    当前
                  </span>
                )}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                固定 1 / 2 / 4 / 7 / 15 / 30 / 60 天阶梯：认识升一级，模糊或不认识则回落。
                适合想回到旧行为或对照结果时使用。
              </p>
            </div>
            {mode !== "ladder" && (
              <button
                onClick={() => handleSwitch("ladder")}
                className="btn-secondary flex-shrink-0 px-3 py-1.5 text-xs"
              >
                切回阶梯
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 参数与数据说明 */}
      <div className="mt-3 rounded-lg border border-line bg-paper/60 p-3 text-[0.75rem] leading-relaxed text-ink-faint">
        <p className="mb-1 text-xs font-medium text-ink-soft">FSRS 参数（只读）</p>
        <p>目标保留率 90% · 最长间隔 365 天 · 开启间隔随机化与短期学习步骤</p>
        <p className="mt-2">
          切换不会丢数据：每个词首次在 FSRS 下复习时才会惰性迁移；切回阶梯会保留 FSRS
          状态，可随时再切回。切换前建议先导出备份（见下方「导出备份」卡片）。
        </p>
      </div>
    </SettingsCard>
  );
}
