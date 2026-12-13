"use client";

import { useState, useSyncExternalStore } from "react";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";
import { SettingsCard } from "./SettingsCard";
import { buildBookmarkletCode, copyText, noopSubscribe } from "./helpers";

/** 只在客户端读取当前站点 origin；服务端 / 水合首帧返回空串 */
const getOrigin = () => (typeof window === "undefined" ? "" : window.location.origin);
const getServerOrigin = () => "";

export function BookmarkletCard() {
  const origin = useSyncExternalStore(noopSubscribe, getOrigin, getServerOrigin);
  const [copying, setCopying] = useState(false);
  const code = origin ? buildBookmarkletCode(origin) : "";

  async function handleCopy() {
    if (!code) return;
    setCopying(true);
    const ok = await copyText(code);
    setCopying(false);
    showToast(ok ? "书签代码已复制" : "复制失败，请长按选中代码手动复制", ok ? "success" : "error");
  }

  return (
    <SettingsCard
      title="书签收词（桌面）"
      description="把一段 javascript: 书签存进书签栏，在网页上选中单词即可打开收词页"
      icon="bookmark"
    >
      {code ? (
        <pre className="mb-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-paper/70 p-3 font-mono text-[0.75rem] leading-relaxed text-ink-soft">
          {code}
        </pre>
      ) : (
        <p className="mb-3 text-xs text-ink-faint">正在生成书签代码…</p>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          onClick={handleCopy}
          disabled={!code || copying}
          className="btn-secondary py-1.5 text-sm"
        >
          <Icon name="bookmark" size={15} />
          {copying ? "复制中..." : "复制书签代码"}
        </button>
      </div>

      <ol className="list-decimal list-inside space-y-1 text-xs leading-relaxed text-ink-soft">
        <li>复制上面的代码；在书签栏右键「添加网页 / 添加书签」，名称填「收词」，网址粘贴整段代码。</li>
        <li>在任意网页（如 X 帖子）选中单词或短语，点一下「收词」书签。</li>
        <li>会打开本站的收词页并自动填入选中文本，确认后即可入库。</li>
      </ol>

      <p className="mt-2 text-[0.75rem] leading-relaxed text-ink-faint">
        桌面 Chrome / Edge 可用；iOS Safari 对 javascript: 书签支持不稳定，不保证可用（手机请用「复制 →
        打开收词页 → 粘贴」）。脚本只读取你主动选中的文本并打开本站，不读取 Cookie、不向第三方发送数据。
      </p>
    </SettingsCard>
  );
}
