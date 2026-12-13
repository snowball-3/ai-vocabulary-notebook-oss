import type { DistributionItem } from "@/lib/stats";

interface DistributionGroupProps {
  title: string;
  items: DistributionItem[];
  emptyText: string;
  barClass: string;
}

function DistributionGroup({ title, items, emptyText, barClass }: DistributionGroupProps) {
  const max = items.reduce((value, item) => Math.max(value, item.count), 0);

  return (
    <div className="space-y-2">
      <p className="section-title">{title}</p>
      {items.length === 0 ? (
        <p className="text-[0.75rem] text-ink-faint">{emptyText}</p>
      ) : (
        items.map((item) => (
          <div key={item.key} className="flex min-w-0 items-center gap-2">
            <span
              className="w-14 flex-shrink-0 truncate text-[0.75rem] text-ink-soft"
              title={item.label}
            >
              {item.label}
            </span>
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-line/50">
              <div
                className={`h-full rounded-full transition-all ${barClass}`}
                style={{
                  width: `${
                    item.count > 0 && max > 0
                      ? Math.max(3, Math.round((item.count / max) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
            <span className="w-7 flex-shrink-0 text-right text-[0.75rem] tabular-nums text-ink-faint">
              {item.count}
            </span>
          </div>
        ))
      )}
    </div>
  );
}

interface DistributionSectionProps {
  stage: DistributionItem[];
  tags: DistributionItem[];
  sources: DistributionItem[];
}

/** 分布：复习阶段 / 标签 Top8 / 来源，统一横向条形 */
export function DistributionSection({ stage, tags, sources }: DistributionSectionProps) {
  return (
    <div className="space-y-4">
      <DistributionGroup
        title="复习阶段"
        items={stage}
        emptyText="还没有词条，先收几个词吧"
        barClass="bg-forest"
      />
      <div className="border-t border-line" />
      <DistributionGroup
        title="标签 Top8"
        items={tags}
        emptyText="还没有给词条打标签"
        barClass="bg-amber"
      />
      <div className="border-t border-line" />
      <DistributionGroup
        title="来源"
        items={sources}
        emptyText="还没有来源数据"
        barClass="bg-moss"
      />
    </div>
  );
}
