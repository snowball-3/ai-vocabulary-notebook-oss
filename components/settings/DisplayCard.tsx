"use client";

import { useSyncExternalStore } from "react";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "@/components/settings/SettingsCard";
import {
  getCurrentUiScale,
  getServerUiScale,
  setUiScale,
  subscribeUiScale,
  UI_SCALE_OPTIONS,
  type UiScale,
} from "@/lib/ui-scale";

/**
 * 「显示与字号」卡片：标准 / 大 / 特大 三档，仅本设备生效。
 * 手机/iPad 默认「大」，桌面默认「标准」；改动立即生效并持久化。
 */
export function DisplayCard() {
  const scale = useSyncExternalStore(
    subscribeUiScale,
    getCurrentUiScale,
    getServerUiScale
  );

  function handleChoose(value: UiScale) {
    setUiScale(value);
  }

  return (
    <SettingsCard
      title="显示与字号"
      description="手机 / iPad 默认「大」，桌面默认「标准」；设置只保存在本设备"
      icon="pen"
    >
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          {UI_SCALE_OPTIONS.map((option) => {
            const active = scale === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => handleChoose(option.value)}
                aria-pressed={active}
                className={`rounded-lg border px-2 py-2 text-center transition-colors ${
                  active
                    ? "border-forest/40 bg-forest-soft text-forest"
                    : "border-line bg-card text-ink-soft hover:bg-paper"
                }`}
              >
                <span className="block text-sm font-semibold">{option.label}</span>
                <span className="mt-0.5 block text-[0.6875rem] text-ink-faint">
                  {option.hint}
                </span>
              </button>
            );
          })}
        </div>

        <div className="rounded-lg border border-line bg-paper-deep/50 px-3 py-2.5">
          <p className="text-[0.6875rem] text-ink-faint">预览</p>
          <p className="mt-1 font-display text-lg font-semibold text-ink">
            settlement
          </p>
          <p className="text-sm text-ink-soft">n. 解决；处理；结算</p>
        </div>

        <p className="flex items-start gap-1.5 text-[0.6875rem] leading-relaxed text-ink-faint">
          <Icon name="spark" size={13} className="mt-0.5 flex-shrink-0 text-amber" />
          <span>
            中文界面使用无衬线字体，英文词头保留衬线；仍可用双指缩放临时放大。
          </span>
        </p>
      </div>
    </SettingsCard>
  );
}
