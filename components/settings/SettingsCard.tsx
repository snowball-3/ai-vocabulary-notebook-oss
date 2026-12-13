import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/Icon";

interface SettingsCardProps {
  title: string;
  description?: string;
  /** 可选的功能图标（装饰用，避免用 Emoji 当图标） */
  icon?: IconName;
  children: ReactNode;
}

/**
 * 设置页统一卡片：索引卡风格
 * 标题（衬线）+ 短线装饰 + 弱化说明 + 细分隔线 + 内容。
 */
export function SettingsCard({ title, description, icon, children }: SettingsCardProps) {
  return (
    <section className="card p-5">
      <header className="mb-4 flex items-start justify-between gap-3 border-b border-line pb-2.5">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-display text-base font-semibold leading-snug text-ink">
            <span className="h-px w-4 flex-shrink-0 bg-line-strong" aria-hidden="true" />
            <span className="truncate">{title}</span>
          </h2>
          {description ? (
            <p className="mt-1 text-[0.75rem] leading-snug text-ink-faint">{description}</p>
          ) : null}
        </div>
        {icon ? (
          <Icon name={icon} size={18} className="mt-0.5 flex-shrink-0 text-ink-faint" />
        ) : null}
      </header>
      {children}
    </section>
  );
}
