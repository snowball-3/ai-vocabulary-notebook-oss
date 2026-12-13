import type { StatsOverview } from "@/lib/stats";
import { Icon, type IconName } from "@/components/ui/Icon";

interface OverviewGridProps {
  overview: StatsOverview;
}

interface OverviewCell {
  label: string;
  value: number;
  /** 数字的语义色（森林绿 / 琥珀 / 陶土红 / 墨色） */
  tone: string;
  icon: IconName;
  title: string;
}

/** 概览 6 格：总词数 / 本月新增 / 已掌握 / 待复习 / 连续天数 / 近 30 天复习次数 */
export function OverviewGrid({ overview }: OverviewGridProps) {
  const cells: OverviewCell[] = [
    {
      label: "词汇总量",
      value: overview.totalWords,
      tone: "text-ink",
      icon: "book",
      title: "词库中的词条总数",
    },
    {
      label: "本月新增",
      value: overview.newThisMonth,
      tone: "text-amber",
      icon: "plus",
      title: "本月新增的词条数",
    },
    {
      label: "已掌握",
      value: overview.mastered,
      tone: "text-forest",
      icon: "check",
      title: "复习阶段达到掌握线的词条数",
    },
    {
      label: "待复习",
      value: overview.due,
      tone: "text-clay",
      icon: "clock",
      title: "当前到期待复习的词条数",
    },
    {
      label: "连续天数",
      value: overview.streakCurrent,
      tone: "text-amber",
      icon: "flame",
      title: "连续有复习记录的天数",
    },
    {
      label: "近30天复习",
      value: overview.reviewCount30d,
      tone: "text-forest",
      icon: "refresh",
      title: "最近 30 天的复习次数",
    },
  ];

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-2 px-0.5">
        <p className="section-title">概览 · Overview</p>
        <p className="text-[0.75rem] tracking-wide text-ink-faint">本机数据</p>
      </div>
      <div className="grid grid-cols-3 overflow-hidden rounded-paper border border-line bg-card shadow-paper">
        {cells.map((cell, index) => (
          <div
            key={cell.label}
            title={cell.title}
            className={`min-w-0 px-2.5 py-3 ${
              index % 3 === 0 ? "" : "border-l border-line"
            } ${index >= 3 ? "border-t border-line" : ""}`}
          >
            <p
              className={`truncate font-display text-[1.625rem] font-semibold leading-none tabular-nums ${cell.tone}`}
            >
              {cell.value}
            </p>
            <p className="mt-1.5 flex min-w-0 items-center gap-1 text-[0.75rem] tracking-wide text-ink-faint">
              <Icon name={cell.icon} size={12} className="flex-shrink-0" />
              <span className="truncate">{cell.label}</span>
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
