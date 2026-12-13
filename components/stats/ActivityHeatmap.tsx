import { dateKeyToDate, formatDateKeyLabel } from "@/lib/date";
import type { DayActivity } from "@/lib/stats";

/** 活动量 5 档色块：底色纸灰，1–4 档用森林绿逐级加深 */
const HEAT_LEVEL_CLASS = [
  "bg-paper-deep/70",
  "bg-forest/20",
  "bg-forest/40",
  "bg-forest/60",
  "bg-forest",
];

interface ActivityHeatmapProps {
  /** 升序，长度 7 * 周数（buildHeatmap） */
  days: DayActivity[];
}

/**
 * 12 周活动热力图：7 行（周一~周日）× N 列，格子 title 显示当天复习/新增数。
 */
export function ActivityHeatmap({ days }: ActivityHeatmapProps) {
  const totalReviews = days.reduce((sum, day) => sum + day.reviews, 0);
  const totalNewWords = days.reduce((sum, day) => sum + day.newWords, 0);
  const activeDays = days.filter((day) => day.reviews > 0 || day.newWords > 0).length;

  // 周一对齐：首格前补空格，使每列正好是一周
  const firstDate = days.length > 0 ? dateKeyToDate(days[0].dateKey) : null;
  const leading = firstDate ? (firstDate.getDay() + 6) % 7 : 0;
  const slots: (DayActivity | null)[] = Array.from({ length: leading }, () => null);
  slots.push(...days);
  while (slots.length % 7 !== 0) slots.push(null);

  const columns: (DayActivity | null)[][] = [];
  for (let index = 0; index < slots.length; index += 7) {
    columns.push(slots.slice(index, index + 7));
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[0.75rem] text-ink-faint">
        <span className="tabular-nums">
          近 {Math.round(days.length / 7)} 周 · 复习{" "}
          <span className="text-forest">{totalReviews}</span> 次 · 新增{" "}
          <span className="text-ink">{totalNewWords}</span> 词
        </span>
        <span className="tabular-nums">活跃 {activeDays} 天</span>
      </div>

      <div className="flex gap-[3px]">
        {columns.map((week, weekIndex) => (
          <div key={`week-${weekIndex}`} className="flex min-w-0 flex-1 flex-col gap-[3px]">
            {week.map((day, dayIndex) =>
              day ? (
                <div
                  key={day.dateKey}
                  title={`${formatDateKeyLabel(day.dateKey)}：复习 ${day.reviews} 次 / 新增 ${day.newWords} 词`}
                  className={`aspect-square w-full rounded-[2px] ${
                    HEAT_LEVEL_CLASS[Math.min(4, Math.max(0, day.level))]
                  }`}
                />
              ) : (
                <div
                  key={`blank-${weekIndex}-${dayIndex}`}
                  aria-hidden
                  className="aspect-square w-full rounded-[2px] opacity-0"
                />
              )
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2 text-[0.75rem] text-ink-faint">
        <span className="truncate">每列一周（周一至周日）· 留白 = 无活动</span>
        <span className="flex flex-shrink-0 items-center gap-1">
          少
          {[1, 2, 3, 4].map((level) => (
            <span key={level} className={`h-2.5 w-2.5 rounded-[2px] ${HEAT_LEVEL_CLASS[level]}`} />
          ))}
          多
        </span>
      </div>
    </div>
  );
}
