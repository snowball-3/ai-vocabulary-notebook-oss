import type { ReactNode } from "react";

interface StatsSectionProps {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
}

/**
 * 统计页统一分区：像资料手册里的一章——
 * 细分隔线 + 小号字距标题 + 一句小注，正文留给图表。
 */
export function StatsSection({ title, subtitle, action, children }: StatsSectionProps) {
  return (
    <section className="card p-4">
      <header className="mb-3 flex items-start justify-between gap-3 border-b border-line pb-2.5">
        <div className="min-w-0">
          <h2 className="section-title flex items-center gap-2">
            <span className="h-px w-4 flex-shrink-0 bg-line-strong" aria-hidden />
            <span className="truncate">{title}</span>
          </h2>
          {subtitle && (
            <p className="mt-1 text-[0.75rem] leading-snug text-ink-faint">{subtitle}</p>
          )}
        </div>
        {action && <div className="flex-shrink-0">{action}</div>}
      </header>
      {children}
    </section>
  );
}
