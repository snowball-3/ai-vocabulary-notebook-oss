import type { WordEntry } from "@/lib/types";

/** 来源域名（答错时展示）：x.com / 其他站点 / 手动录入 */
export function sourceDomainLabel(word: WordEntry): string {
  const url = word.sourceUrl?.trim();
  if (!url) return "手动录入";
  try {
    const host = new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    if (host === "x.com" || host.endsWith(".x.com")) return "x.com";
    if (host === "twitter.com" || host.endsWith(".twitter.com")) return "x.com";
    return host;
  } catch {
    return "其他来源";
  }
}

/** 毫秒 → 「1 分 05 秒」/「42 秒」 */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds} 秒`;
  return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
}
