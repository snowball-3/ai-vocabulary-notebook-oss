import type { DayActivity } from "@/lib/stats";
import { formatDateKeyLabel } from "@/lib/date";

interface TrendBarsProps {
  /** 升序的最近 N 天（复用 buildHeatmap 的最后 N 条，不新增聚合口径） */
  days: DayActivity[];
}

/**
 * 近 14 天趋势条：复习 = 森林绿，新增 = 墨色。
 * 纯 CSS 柱状，不引入图表库；高度按窗口内最大值归一。
 */
export function TrendBars({ days }: TrendBarsProps) {
  const max = days.reduce(
    (value, day) => Math.max(value, day.reviews, day.newWords),
    0
  );
  const safeMax = max > 0 ? max : 1;
  const reviewTotal = days.reduce((sum, day) => sum + day.reviews, 0);
  const newTotal = days.reduce((sum, day) => sum + day.newWords, 0);
  const firstKey = days[0]?.dateKey ?? "";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[0.75rem] text-ink-faint">
        <span className="flex items-center gap-2.5">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-[1px] bg-forest" aria-hidden />
            复习
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-[1px] bg-ink/70" aria-hidden />
            新增
          </span>
        </span>
        <span className="tabular-nums">
          共 {reviewTotal} 次 / {newTotal} 词
        </span>
      </div>

      <div className="flex h-20 items-end gap-[3px]">
        {days.map((day) => (
          <div
            key={day.dateKey}
            title={`${formatDateKeyLabel(day.dateKey)}：复习 ${day.reviews} 次 / 新增 ${day.newWords} 词`}
            className="flex h-full min-w-0 flex-1 items-end justify-center gap-[2px]"
          >
            <span
              className="w-[38%] rounded-t-[1px] bg-forest"
              style={{ height: `${Math.max(3, (day.reviews / safeMax) * 100)}%` }}
            />
            <span
              className="w-[38%] rounded-t-[1px] bg-ink/70"
              style={{ height: `${Math.max(3, (day.newWords / safeMax) * 100)}%` }}
            />
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between text-[0.75rem] tabular-nums text-ink-faint">
        <span>{firstKey ? firstKey.slice(5).replace("-", "/") : ""}</span>
        <span>今天</span>
      </div>
    </div>
  );
}
