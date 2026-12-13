/** 设置 / 备份相关的小工具（纯函数，不依赖 React） */

/** useSyncExternalStore 用的空订阅（这些值只在客户端读取，不需要监听外部变化） */
export const noopSubscribe = () => () => {};

/** 把 ISO 时间格式化为 "YYYY-MM-DD HH:mm"；非法值返回 "—" */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

/** 距某个 ISO 时间过了几个整天；无值或非法返回 null，未来时间按 0 天算 */
export function daysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const diff = Date.now() - date.getTime();
  if (diff <= 0) return 0;
  return Math.floor(diff / 86_400_000);
}

/** 快照 label 的中文展示名（未知 label 原样显示） */
export function snapshotLabelText(label: string): string {
  const labels: Record<string, string> = {
    "import:before": "导入前自动快照",
    "restore:before": "恢复前自动快照",
    manual: "手动快照",
  };
  return labels[label] ?? label;
}

/**
 * 复制文本：优先 Clipboard API，失败时回退到 textarea + execCommand（老浏览器/非安全上下文）。
 * 返回是否复制成功。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续尝试兼容方案
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 生成书签脚本代码：读取当前页面选区 → 打开 /capture#text=...
 * - 只读取用户主动选中的文本，不碰 Cookie / DOM / 第三方请求
 * - 用 URL fragment（#）传文本，内容不会进入服务器访问日志
 */
export function buildBookmarkletCode(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return (
    "javascript:(()=>{" +
    "const t=(window.getSelection?String(window.getSelection()):'').replace(/\\s+/g,' ').trim().slice(0,300);" +
    "if(!t){alert('请先选中要收的单词或短语');return}" +
    `window.open('${base}/capture#text='+encodeURIComponent(t),'_blank','noopener')` +
    "})()"
  );
}
