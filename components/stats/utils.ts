import type { WordEntry } from "@/lib/types";

/** 来源域名（用于词条列表 / 温故卡）：x.com / 其他站点 / 手动 */
export function sourceDomainLabel(word: WordEntry): string {
  const url = word.sourceUrl?.trim();
  if (!url) return "手动";
  try {
    const host = new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    if (host === "x.com" || host.endsWith(".x.com")) return "x.com";
    if (host === "twitter.com" || host.endsWith(".twitter.com")) return "x.com";
    return host;
  } catch {
    return "其他来源";
  }
}
