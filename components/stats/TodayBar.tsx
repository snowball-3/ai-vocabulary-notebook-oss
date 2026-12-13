import { formatDateKeyLabel } from "@/lib/date";
import { Icon } from "@/components/ui/Icon";

interface TodayBarProps {
  todayKey: string;
  reviewsToday: number;
  newWordsToday: number;
  streakCurrent: number;
}

interface TodayMetric {
  label: string;
  value: number;
  tone: string;
}

/** 「今日」条：今天复习 N 次、新增 M 词、连续 X 天 */
export function TodayBar({ todayKey, reviewsToday, newWordsToday, streakCurrent }: TodayBarProps) {
  const metrics: TodayMetric[] = [
    { label: "今天复习", value: reviewsToday, tone: "text-forest" },
    { label: "今天新增", value: newWordsToday, tone: "text-ink" },
    { label: "连续天数", value: streakCurrent, tone: "text-amber" },
  ];
  const idle = reviewsToday === 0 && newWordsToday === 0;

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-ink-soft">
          <Icon name="calendar" size={14} className="flex-shrink-0 text-ink-faint" />
          <span className="truncate">今天 · {formatDateKeyLabel(todayKey)}</span>
        </p>
        {idle ? (
          <span className="badge-ok flex-shrink-0">还没开始</span>
        ) : (
          <span className="badge-warn flex-shrink-0">进行中</span>
        )}
      </div>
      <div className="grid grid-cols-3 divide-x divide-line text-center">
        {metrics.map((metric) => (
          <div key={metric.label} className="min-w-0 px-2 py-3">
            <p
              className={`truncate font-display text-[1.375rem] font-semibold leading-none tabular-nums ${metric.tone}`}
            >
              {metric.value}
            </p>
            <p className="mt-1 truncate text-[0.75rem] tracking-wide text-ink-faint">
              {metric.label}
            </p>
          </div>
        ))}
      </div>
      {idle && (
        <p className="border-t border-line px-3.5 py-2 text-[0.75rem] leading-snug text-ink-faint">
          今天还没有复习或新增，去复习几个词让热力图亮起来吧。
        </p>
      )}
    </div>
  );
}
