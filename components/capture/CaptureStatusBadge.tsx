/**
 * 收词状态徽标：文案必须区分「待补全 / 补全中 / 失败 / 已入库」，
 * 不允许把失败或待补全伪装成成功。
 */
export type CaptureDisplayStatus = "pending" | "enriching" | "failed" | "done";

const STATUS_STYLES: Record<CaptureDisplayStatus, { label: string; className: string }> = {
  pending: { label: "待补全", className: "badge-warn" },
  enriching: { label: "补全中", className: "badge-due" },
  failed: { label: "失败", className: "badge-danger" },
  done: { label: "已入库", className: "badge-ok" },
};

interface CaptureStatusBadgeProps {
  status: CaptureDisplayStatus;
}

export function CaptureStatusBadge({ status }: CaptureStatusBadgeProps) {
  const { label, className } = STATUS_STYLES[status];
  return <span className={`${className} flex-shrink-0 whitespace-nowrap`}>{label}</span>;
}
