/**
 * 本地日期工具（统一"日界"口径）。
 *
 * 背景：项目此前用 `new Date().toISOString().slice(0,10)` 判断"今天"，
 * 那是 UTC 日期；东八区在 08:00 之前会把昨天/今天算错，连击和"今日已复习"都会错位。
 * 统计页、热力图、日历、连击都必须走这里，禁止再用 UTC 切片。
 *
 * 约定：dateKey = 本地时区的 `YYYY-MM-DD`；monthKey = `YYYY-MM`。
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地日期键：YYYY-MM-DD */
export function toLocalDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 本地月份键：YYYY-MM */
export function toLocalMonthKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

/** ISO 时间字符串 → 本地日期键；非法输入返回空串 */
export function dateKeyFromIso(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return toLocalDateKey(date);
}

/** "YYYY-MM-DD" → 本地当天 0 点的 Date；非法返回 null */
export function dateKeyToDate(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function startOfLocalDay(date: Date = new Date()): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function endOfLocalDay(date: Date = new Date()): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

export function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
}

/** 两个时间点相差的整天数（to - from，向下取整；负数表示反序） */
export function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.floor((to - from) / MS_PER_DAY);
}

/** 某天的中文标签：11月7日 周五 */
export function formatDateKeyLabel(key: string): string {
  const date = dateKeyToDate(key);
  if (!date) return key;
  const week = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
  return `${date.getMonth() + 1}月${date.getDate()}日 ${week}`;
}

export function formatMonthLabel(year: number, monthIndex: number): string {
  return `${year} 年 ${monthIndex + 1} 月`;
}

export interface CalendarCell {
  key: string;
  year: number;
  monthIndex: number;
  day: number;
  /** 是否属于当前展示月份 */
  inMonth: boolean;
  /** 是否今天（本地时区） */
  isToday: boolean;
}

/**
 * 生成月历网格（周一为一周第一天，6 行 × 7 列 = 42 格）。
 * @param year 年
 * @param monthIndex 0-11
 */
export function getCalendarGrid(year: number, monthIndex: number, now: Date = new Date()): CalendarCell[] {
  const first = new Date(year, monthIndex, 1);
  // getDay(): 周日=0 → 转成周一=0
  const leading = (first.getDay() + 6) % 7;
  const gridStart = new Date(year, monthIndex, 1 - leading);
  const todayKey = toLocalDateKey(now);

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const key = toLocalDateKey(date);
    cells.push({
      key,
      year: date.getFullYear(),
      monthIndex: date.getMonth(),
      day: date.getDate(),
      inMonth: date.getMonth() === monthIndex,
      isToday: key === todayKey,
    });
  }
  return cells;
}

/** 最近 N 天（含今天）的日期键，升序 */
export function recentDateKeys(days: number, now: Date = new Date()): string[] {
  const keys: string[] = [];
  const start = startOfLocalDay(now);
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = addLocalDays(start, -i);
    keys.push(toLocalDateKey(date));
  }
  return keys;
}
