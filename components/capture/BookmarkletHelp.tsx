"use client";

import { Icon } from "@/components/ui/Icon";
import { showToast } from "@/components/Toast";

/** 用当前页面域名生成书签脚本；桌面 Chrome/Edge 可把它存到书签栏。 */
function buildBookmarklet(origin: string): string {
  const base = `${origin || "https://你的域名"}/capture#text=`;
  return `javascript:(()=>{const s=(window.getSelection()?.toString()||prompt('要收的单词：')||'').trim();if(!s)return;window.open('${base}'+encodeURIComponent(s),'_blank')})()`;
}

/**
 * 书签脚本说明（桌面）。只读取用户主动选中的文本，
 * 打开 /capture#text=... 后由收词页自动填充。
 */
export function BookmarkletHelp() {
  async function handleCopy() {
    const code = buildBookmarklet(window.location.origin);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("NO_CLIPBOARD");
      await navigator.clipboard.writeText(code);
      showToast("书签脚本已复制", "success");
    } catch {
      showToast("复制失败，请手动选择下方代码复制", "error");
    }
  }

  return (
    <details className="card px-4 py-3">
      <summary className="flex items-center gap-2 text-sm font-semibold text-ink cursor-pointer select-none">
        <Icon name="bookmark" size={15} className="text-forest flex-shrink-0" />
        书签脚本：选中单词，一键打开收词页
      </summary>

      <div className="mt-3 space-y-3">
        <ol className="text-xs text-ink-soft space-y-1.5 list-decimal list-inside leading-relaxed">
          <li>桌面浏览器（Chrome / Edge）新建一个书签，名称如「收词」。</li>
          <li>把下方代码（把「你的域名」换成实际访问域名）粘贴到书签的网址里。</li>
          <li>在任意网页选中英文单词 → 点该书签 → 自动打开已填好单词的收词页。</li>
        </ol>

        <pre className="text-[0.75rem] leading-relaxed text-ink-soft bg-paper-deep border border-line rounded-lg p-3 overflow-x-auto whitespace-pre-wrap break-all">
          <code>{buildBookmarklet("你的域名")}</code>
        </pre>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleCopy} className="btn-secondary px-3 py-1.5 text-xs">
            <Icon name="bookmark" size={15} />
            复制书签代码
          </button>
          <span className="text-[0.75rem] text-ink-faint">只读取你主动选中的文字</span>
        </div>

        <p className="text-[0.75rem] text-amber leading-relaxed">
          注意：手机 iOS 上 `javascript:` 书签不可靠，手机请用「复制 → 打开生词本 → 从剪贴板粘贴」。
          个别站点 CSP 可能拦截书签脚本，此时也改用手动粘贴。
        </p>
      </div>
    </details>
  );
}
