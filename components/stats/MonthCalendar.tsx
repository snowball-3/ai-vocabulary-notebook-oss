"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { WordEntry } from "@/lib/types";
import { formatDateKeyLabel, formatMonthLabel, toLocalDateKey } from "@/lib/date";
import { buildMonthCalendar, groupWordsByDay } from "@/lib/stats";
import { sourceDomainLabel } from "@/components/stats/utils";
import { Icon } from "@/components/ui/Icon";
import { formatMeaningCn } from "@/lib/meaning";

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

/** 新增词条 5 档色块：0 = 纸灰，1–4 由琥珀过渡到森林绿 */
const CALENDAR_LEVEL_CLASS = [
  "border-line/70 bg-paper-deep/40 text-ink-faint",
  "border-amber/20 bg-amber/15 text-ink-soft",
  "border-amber/30 bg-amber/30 text-ink",
  "border-forest/25 bg-forest/35 text-ink",
  "border-forest bg-forest text-paper",
];

/** 图例用的纯色块（无数字） */
const CALENDAR_SWATCH_CLASS = [
  "bg-paper-deep/70",
  "bg-amber/20",
  "bg-amber/35",
  "bg-forest/40",
  "bg-forest",
];

function levelOf(count: number, maxCount: number): number {
  if (count <= 0) return 0;
  if (maxCount <= 1) return 4;
  return Math.min(4, Math.max(1, Math.ceil((count / maxCount) * 4)));
}

interface MonthCalendarProps {
  words: WordEntry[];
}

/**
 * 词历：月份切换 + 新增词条 4 档色块；点某天在下方列出当天新增词条。
 * 数据口径全部来自 lib/stats / lib/date（本地日界）。
 */
export function MonthCalendar({ words }: MonthCalendarProps) {
  const today = useMemo(() => new Date(), []);
  const todayKey = toLocalDateKey(today);
  const [view, setView] = useState(() => ({ year: today.getFullYear(), monthIndex: today.getMonth() }));
  const [selectedKey, setSelectedKey] = useState<string | null>(todayKey);

  const isCurrentMonth =
    view.year === today.getFullYear() && view.monthIndex === today.getMonth();

  const calendar = useMemo(
    () => buildMonthCalendar(words, view.year, view.monthIndex),
    [words, view.year, view.monthIndex]
  );
  const wordsByDay = useMemo(() => groupWordsByDay(words), [words]);
  const selectedWords = useMemo(() => {
    if (!selectedKey) return [];
    const list = wordsByDay.get(selectedKey) ?? [];
    return [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [wordsByDay, selectedKey]);
  const maxCount = useMemo(() => {
    const values = Object.values(calendar.counts);
    return values.reduce((max, value) => Math.max(max, value), 0);
  }, [calendar.counts]);

  function shiftMonth(delta: number) {
    const next = new Date(view.year, view.monthIndex + delta, 1);
    setView({ year: next.getFullYear(), monthIndex: next.getMonth() });
    setSelectedKey(null);
  }

  function goToday() {
    setView({ year: today.getFullYear(), monthIndex: today.getMonth() });
    setSelectedKey(todayKey);
  }

  return (
    <div className="space-y-3">
      {/* 月份切换 */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          aria-label="上个月"
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-ink/5 hover:text-ink"
        >
          <Icon name="chevron-left" size={17} />
        </button>
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate font-display text-base font-semibold text-ink">
            {formatMonthLabel(view.year, view.monthIndex)}
          </p>
          {!isCurrentMonth && (
            <button
              type="button"
              onClick={goToday}
              className="flex-shrink-0 rounded-full border border-line px-2 py-0.5 text-[0.75rem] text-ink-soft transition-colors hover:border-forest hover:text-forest"
            >
              回到本月
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => shiftMonth(1)}
          aria-label="下个月"
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-ink/5 hover:text-ink"
        >
          <Icon name="chevron-right" size={17} />
        </button>
      </div>

      {/* 星期表头 */}
      <div className="grid grid-cols-7 gap-1 text-center text-[0.75rem] tracking-wide text-ink-faint">
        {WEEKDAY_LABELS.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>

      {/* 42 格：像手册上的方格纸 */}
      <div className="grid grid-cols-7 gap-1">
        {calendar.cells.map((cell) => {
          const count = calendar.counts[cell.key] ?? 0;
          const selected = cell.key === selectedKey;
          const level = levelOf(count, maxCount);
          return (
            <button
              key={cell.key}
              type="button"
              disabled={!cell.inMonth}
              onClick={() => setSelectedKey(cell.key)}
              title={`${formatDateKeyLabel(cell.key)}：新增 ${count} 词`}
              aria-label={`${formatDateKeyLabel(cell.key)}，新增 ${count} 词`}
              className={`flex aspect-square min-w-0 items-center justify-center rounded-[3px] border text-[0.75rem] tabular-nums transition-colors ${
                cell.inMonth
                  ? CALENDAR_LEVEL_CLASS[level]
                  : "cursor-default border-transparent bg-transparent text-ink-faint/30"
              } ${selected ? "ring-2 ring-inset ring-ink" : ""} ${
                cell.isToday ? "font-semibold" : ""
              }`}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      {/* 图例 */}
      <div className="flex items-center justify-between gap-2 text-[0.75rem] text-ink-faint">
        <span>色块：当天新增词数</span>
        <span className="flex flex-shrink-0 items-center gap-1">
          少
          {[1, 2, 3, 4].map((level) => (
            <span
              key={level}
              className={`h-2.5 w-2.5 rounded-[2px] ${CALENDAR_SWATCH_CLASS[level]}`}
            />
          ))}
          多
        </span>
      </div>

      {/* 所选日期的新增词条 */}
      <div className="border-t border-line pt-2.5">
        {!selectedKey ? (
          <p className="text-[0.75rem] text-ink-faint">点击日历中的某天，查看当天新增的词条</p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-xs font-medium text-ink-soft">
                {formatDateKeyLabel(selectedKey)}
              </p>
              <span className="flex-shrink-0 text-[0.75rem] tabular-nums text-ink-faint">
                新增 {selectedWords.length} 词
              </span>
            </div>
            {selectedWords.length === 0 ? (
              <p className="mt-1 text-[0.75rem] text-ink-faint">这天没有新增词条</p>
            ) : (
              <ul className="mt-1.5 max-h-72 space-y-1 overflow-y-auto">
                {selectedWords.map((word) => (
                  <li key={word.id} className="min-w-0">
                    <Link
                      href={`/words/${word.id}`}
                      className="block rounded-md px-2 py-1.5 transition-colors hover:bg-paper-deep/60"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-display text-sm font-medium text-ink">
                          {word.word}
                        </span>
                        <span className="max-w-[6rem] flex-shrink-0 truncate text-[0.75rem] text-ink-faint">
                          {sourceDomainLabel(word)}
                        </span>
                      </div>
                      <p className="truncate text-xs text-ink-soft">{formatMeaningCn(word.meaningCn)}</p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
