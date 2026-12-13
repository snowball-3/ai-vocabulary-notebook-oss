"use client";

/**
 * 界面字号档位（仅本设备生效，不参与多端同步）。
 *
 * 实现方式：改 <html> 的 font-size，Tailwind 的 rem 字号/间距整体等比放大；
 * 因此要求全站字号使用 rem（已把历史遗留的 px 字号迁移为 rem）。
 * 手机/iPad 默认「大」，桌面默认「标准」。
 */

export type UiScale = "standard" | "large" | "xlarge";

const STORAGE_KEY = "ai-vocab-ui-scale";
/** 视口 ≤ 1024px 视为手机/iPad，默认「大」；桌面默认「标准」 */
const MOBILE_QUERY = "(max-width: 1024px)";

export const UI_SCALE_OPTIONS: Array<{
  value: UiScale;
  label: string;
  hint: string;
}> = [
  { value: "standard", label: "标准", hint: "桌面默认" },
  { value: "large", label: "大", hint: "手机默认" },
  { value: "xlarge", label: "特大", hint: "更清晰" },
];

export function isUiScale(value: unknown): value is UiScale {
  return value === "standard" || value === "large" || value === "xlarge";
}

export function getStoredUiScale(): UiScale | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isUiScale(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function getDefaultUiScale(): UiScale {
  if (typeof window === "undefined") return "standard";
  try {
    return window.matchMedia(MOBILE_QUERY).matches ? "large" : "standard";
  } catch {
    return "standard";
  }
}

/** 当前应使用的档位：用户选过的优先，否则按设备给默认 */
export function resolveUiScale(): UiScale {
  return getStoredUiScale() ?? getDefaultUiScale();
}

/** 只应用属性（首屏内联脚本也用同一套 data-ui-scale 约定） */
export function applyUiScale(scale: UiScale): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-ui-scale", scale);
}

/** 当前档位（useSyncExternalStore 的 client snapshot） */
export function getCurrentUiScale(): UiScale {
  return resolveUiScale();
}

export function setUiScale(scale: UiScale): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, scale);
  } catch {
    // localStorage 不可用（隐私模式等）：只做本次生效
  }
  applyUiScale(scale);
  window.dispatchEvent(
    new CustomEvent("vocab:ui-scale-changed", { detail: { scale } })
  );
}
/** 供 useSyncExternalStore：事件驱动（同标签页 CustomEvent + 跨标签 storage） */
export function subscribeUiScale(callback: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = () => callback();
  window.addEventListener("vocab:ui-scale-changed", handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener("vocab:ui-scale-changed", handler);
    window.removeEventListener("storage", handler);
  };
}

/** 服务端渲染/首帧兜底（与首屏内联脚本的标准档一致） */
export function getServerUiScale(): UiScale {
  return "standard";
}