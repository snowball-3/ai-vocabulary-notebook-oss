"use client";

import { useState, useSyncExternalStore } from "react";
import { showToast } from "@/components/Toast";
import { Icon } from "@/components/ui/Icon";
import { BackButton } from "@/components/ui/BackButton";
import {
  getReminderSettings,
  saveReminderSettings,
  requestNotificationPermission,
  canNotify,
  type ReminderSettings,
} from "@/lib/notifications";
import { getTheme, setTheme, type Theme } from "@/lib/theme";
import { DEFAULT_INTERVALS_DAYS, getReviewIntervals, saveReviewIntervals } from "@/lib/review";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { BackupExportCard } from "@/components/settings/BackupExportCard";
import { BackupImportCard } from "@/components/settings/BackupImportCard";
import { SnapshotCard } from "@/components/settings/SnapshotCard";
import { BookmarkletCard } from "@/components/settings/BookmarkletCard";
import { CaptureInboxCard } from "@/components/settings/CaptureInboxCard";
import { ExportCard } from "@/components/settings/ExportCard";
import { SchedulerCard } from "@/components/settings/SchedulerCard";
import { DictStatusCard } from "@/components/settings/DictStatusCard";
import { EnrichBackfillCard } from "@/components/settings/EnrichBackfillCard";
import { SyncCard } from "@/components/settings/SyncCard";
import { DisplayCard } from "@/components/settings/DisplayCard";
import { VoiceCard } from "@/components/settings/VoiceCard";
import { LogoutCard } from "@/components/settings/LogoutCard";

// 通知权限只能在客户端读取（服务端没有 Notification），用 useSyncExternalStore
// 在水合后再取客户端快照，避免水合不一致，也不需要 lint 豁免。
const subscribeNotificationPermission = () => () => {};
const getNotificationPermissionSnapshot = () => canNotify();
const getNotificationPermissionServerSnapshot = () => false;

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

export default function SettingsPage() {
  // Reminder settings
  const [reminder, setReminder] = useState<ReminderSettings>(getReminderSettings);
  const notifyPermission = useSyncExternalStore(
    subscribeNotificationPermission,
    getNotificationPermissionSnapshot,
    getNotificationPermissionServerSnapshot
  );
  // 用户在本页触发权限申请后，用本地覆盖值立即反映结果
  const [notifyOverride, setNotifyOverride] = useState<boolean | null>(null);
  const notifyAllowed = notifyOverride ?? notifyPermission;

  // Theme
  const [theme, setThemeState] = useState<Theme>(getTheme);

  // Review intervals
  const [intervals, setIntervals] = useState<number[]>(getReviewIntervals);
  const [editingIntervals, setEditingIntervals] = useState(false);

  // 导入等写操作后自增，用于刷新快照列表和收词箱数量
  const [dataVersion, setDataVersion] = useState(0);

  function handleReminderToggle() {
    const next: ReminderSettings = { ...reminder, enabled: !reminder.enabled };
    setReminder(next);
    saveReminderSettings(next);
    if (next.enabled && !notifyAllowed) {
      requestNotificationPermission().then((granted) => {
        setNotifyOverride(granted);
        if (!granted) {
          showToast("请在浏览器设置中允许通知权限", "info");
        }
      });
    }
  }

  function handleTimeChange(hour: number, minute: number) {
    const next: ReminderSettings = { ...reminder, hour, minute };
    setReminder(next);
    saveReminderSettings(next);
  }

  async function handleEnableNotifications() {
    const granted = await requestNotificationPermission();
    setNotifyOverride(granted);
    if (granted) {
      showToast("通知权限已开启", "success");
    } else {
      showToast("通知权限被拒绝，请在浏览器设置中修改", "error");
    }
  }

  function handleThemeChange(t: Theme) {
    setThemeState(t);
    setTheme(t);
  }

  function handleIntervalsSave() {
    if (intervals.length < 2) {
      showToast("至少需要 2 个复习阶段", "info");
      return;
    }
    saveReviewIntervals(intervals);
    setEditingIntervals(false);
    showToast("复习间隔已更新", "success");
  }

  function handleIntervalsReset() {
    setIntervals([...DEFAULT_INTERVALS_DAYS]);
    saveReviewIntervals(DEFAULT_INTERVALS_DAYS);
    setEditingIntervals(false);
    showToast("已恢复默认间隔", "success");
  }

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="btn-ghost flex-shrink-0 px-1.5 text-ink-soft" iconSize={20} />
          <div className="min-w-0 flex-1">
            <p className="section-title">偏好与数据</p>
            <h1 className="font-display text-lg font-semibold leading-tight text-ink">设置</h1>
          </div>
        </div>
      </header>

      <main className="flex-1 space-y-4 px-4 py-4">
        {/* Notice */}
        <section className="card border-amber/30 bg-amber-soft/60 p-4">
          <div className="flex items-start gap-2.5">
            <Icon name="book" size={16} className="mt-0.5 flex-shrink-0 text-amber" />
            <div className="min-w-0">
              <p className="text-xs font-medium tracking-wide text-amber">数据说明</p>
              <p className="mt-1 text-xs leading-relaxed text-ink-soft">
                本应用数据保存在本机浏览器中（IndexedDB）。清除浏览器数据可能导致词库丢失，请定期导出备份。
              </p>
            </div>
          </div>
        </section>

        <p className="section-title px-1 pt-1">偏好</p>

        {/* Appearance */}
        <SettingsCard title="外观" description="选择主题模式" icon="spark">
          <div className="grid grid-cols-3 gap-2">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.value}
                onClick={() => handleThemeChange(option.value)}
                aria-pressed={theme === option.value}
                className={`rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${
                  theme === option.value
                    ? "border-forest/40 bg-forest-soft text-forest"
                    : "border-line bg-card text-ink-soft hover:bg-paper"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </SettingsCard>

        {/* Display / font scale */}
        <DisplayCard />

        {/* 语音与发音：音色 / 三档语速 / 文章停顿 / 试听 */}
        <VoiceCard />

        <p className="section-title px-1 pt-1">复习</p>

        {/* Reminder Settings */}
        <SettingsCard
          title="复习提醒"
          description="基于艾宾浩斯遗忘曲线，每天定时提醒你复习到期的单词"
          icon="clock"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-ink-soft">开启每日提醒</span>
            <button
              onClick={handleReminderToggle}
              aria-pressed={reminder.enabled}
              className={`toggle ${reminder.enabled ? "toggle-on" : "toggle-off"}`}
            >
              <span className="toggle-knob" />
            </button>
          </div>

          {reminder.enabled && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="text-xs text-ink-faint">提醒时间</label>
              <select
                value={reminder.hour}
                onChange={(e) => handleTimeChange(Number(e.target.value), reminder.minute)}
                aria-label="提醒小时"
                className="input w-20 px-2 py-1.5 text-center text-sm"
              >
                {Array.from({ length: 24 }, (_, i) => (
                  <option key={i} value={i}>
                    {String(i).padStart(2, "0")}
                  </option>
                ))}
              </select>
              <span className="text-ink-faint">:</span>
              <select
                value={reminder.minute}
                onChange={(e) => handleTimeChange(reminder.hour, Number(e.target.value))}
                aria-label="提醒分钟"
                className="input w-20 px-2 py-1.5 text-center text-sm"
              >
                {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                  <option key={m} value={m}>
                    {String(m).padStart(2, "0")}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
            <span className="flex items-center gap-2 text-sm text-ink-soft">
              桌面通知
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  notifyAllowed ? "bg-forest" : "bg-clay"
                }`}
                aria-hidden="true"
              />
            </span>
            {!notifyAllowed && (
              <button
                onClick={handleEnableNotifications}
                className="text-xs font-medium text-forest hover:underline"
              >
                开启通知
              </button>
            )}
            {notifyAllowed && <span className="badge-ok">已开启</span>}
          </div>
        </SettingsCard>

        {/* Review Intervals */}
        <SettingsCard
          title="复习间隔"
          description="自定义艾宾浩斯间隔天数（第 1 个为 0 = 当天，后面依次递增）"
          icon="calendar"
        >
          {editingIntervals ? (
            <div className="space-y-3">
              <input
                value={intervals.join(", ")}
                onChange={(e) => {
                  const nums = e.target.value
                    .split(",")
                    .map((s) => parseInt(s.trim(), 10))
                    .filter((n) => !isNaN(n) && n >= 0);
                  if (nums.length > 0) setIntervals(nums);
                }}
                aria-label="复习间隔天数"
                className="input text-sm"
                placeholder="0, 1, 2, 4, 7, 15, 30, 60"
                suppressHydrationWarning
              />
              <div className="flex flex-wrap gap-2">
                <button onClick={handleIntervalsSave} className="btn-primary py-1.5 text-sm">
                  保存
                </button>
                <button onClick={handleIntervalsReset} className="btn-secondary py-1.5 text-sm">
                  恢复默认
                </button>
                <button
                  onClick={() => {
                    setIntervals(getReviewIntervals());
                    setEditingIntervals(false);
                  }}
                  className="btn-secondary py-1.5 text-sm"
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div>
              <div className="mb-3 flex flex-wrap gap-1.5">
                {intervals.map((day, i) => (
                  <span key={i} className={i === 0 ? "tag-active" : "tag-default"}>
                    {day === 0 ? "当天" : `${day}天`}
                  </span>
                ))}
              </div>
              <button
                onClick={() => setEditingIntervals(true)}
                className="btn-secondary py-1.5 text-sm"
              >
                自定义
              </button>
            </div>
          )}
        </SettingsCard>

        {/* Scheduler (ladder ↔ FSRS) */}
        <SchedulerCard />

        <p className="section-title px-1 pt-1">数据与工具</p>

        {/* Local dictionary status */}
        <DictStatusCard />

        {/* 旧词补全：把旧版词条升级到 v2 内容（词族/短语/多例句） */}
        <EnrichBackfillCard />

        {/* 多端同步：设备 / 状态 / 立即同步 */}
        <SyncCard />

        {/* 登录与安全（单用户密码保护 / 退出登录） */}
        <LogoutCard />

        {/* Bookmarklet */}
        <BookmarkletCard />

        {/* Capture inbox */}
        <CaptureInboxCard refreshKey={dataVersion} />

        {/* 词表导出：CSV / Anki / Markdown */}
        <ExportCard refreshKey={dataVersion} />

        {/* Export */}
        <BackupExportCard />

        {/* Import */}
        <BackupImportCard onImported={() => setDataVersion((v) => v + 1)} />

        {/* Snapshots */}
        <SnapshotCard refreshKey={dataVersion} />
      </main>
    </div>
  );
}