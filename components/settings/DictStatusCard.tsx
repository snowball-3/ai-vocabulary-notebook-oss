"use client";

import { useEffect, useState } from "react";
import { getDictMeta, type DictMeta } from "@/lib/dict";
import { SettingsCard } from "@/components/settings/SettingsCard";

/**
 * 本地词典状态卡：用于确认词典数据是否随构建/部署生效。
 * 收词时词典优先，数据缺失会静默回退 AI，这里给出可见的状态与排障提示。
 */
export function DictStatusCard() {
  const [meta, setMeta] = useState<DictMeta | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const data = await getDictMeta();
      if (!alive) return;
      if (data) setMeta(data);
      else setFailed(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <SettingsCard
      title="本地词典"
      description="收词时优先查本地词库（ECDICT 子集），未收录再调用 AI。"
      icon="book"
    >
      {failed ? (
        <div className="space-y-1 text-sm text-clay">
          <p>词典数据未能加载。</p>
          <p className="text-xs leading-relaxed text-clay/80">
            请确认 `public/dict/` 已随构建部署；开发环境可 Ctrl+Shift+R 强刷新，
            或在 DevTools → Application 里清除旧 Service Worker 缓存后再试。
          </p>
        </div>
      ) : !meta ? (
        <p className="text-sm text-ink-faint">读取中…</p>
      ) : (
        <div className="space-y-1.5 text-sm text-ink">
          <p>
            词条{" "}
            <span className="font-semibold tabular-nums">
              {meta.entryCount.toLocaleString("zh-CN")}
            </span>{" "}
            条
            {typeof meta.phoneticCount === "number" && meta.phoneticCount > 0 ? (
              <>
                {" "}· 音标{" "}
                <span className="font-semibold tabular-nums">
                  {meta.phoneticCount.toLocaleString("zh-CN")}
                </span>{" "}
                条
              </>
            ) : null}
          </p>
          <p className="text-xs text-ink-faint">
            来源：{meta.source || "ECDICT"}（{meta.license || "MIT"}）
          </p>
          <p className="text-xs text-ink-faint">音标：{meta.phoneticSource || "—"}</p>
          {meta.builtAt ? (
            <p className="text-xs text-ink-faint">
              构建于 {new Date(meta.builtAt).toLocaleString("zh-CN")}
            </p>
          ) : null}
        </div>
      )}
    </SettingsCard>
  );
}
