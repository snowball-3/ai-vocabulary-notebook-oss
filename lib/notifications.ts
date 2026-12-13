const SETTINGS_KEY = "ai-vocab-reminder-settings";

export interface ReminderSettings {
  enabled: boolean;
  hour: number; // 0-23
  minute: number; // 0-59
}

const DEFAULT_SETTINGS: ReminderSettings = {
  enabled: false,
  hour: 9,
  minute: 0,
};

export function getReminderSettings(): ReminderSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS;
}

export function saveReminderSettings(settings: ReminderSettings): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!("Notification" in window)) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  const result = await Notification.requestPermission();
  return result === "granted";
}

export function canNotify(): boolean {
  return "Notification" in window && Notification.permission === "granted";
}

export function sendReminderNotification(
  dueCount: number,
  sampleWords: string[]
): void {
  if (!canNotify()) return;

  const body =
    dueCount === 1
      ? `"${sampleWords[0]}" 等待复习`
      : `${sampleWords.slice(0, 3).join("、")}${dueCount > 3 ? "等" : ""} ${dueCount} 个单词待复习`;

  const notification = new Notification("📚 该复习单词了", {
    body,
    icon: "/manifest-icon-192x192.png",
    badge: "/manifest-icon-192x192.png",
    tag: "ai-vocab-reminder",
    requireInteraction: true,
  });

  notification.onclick = () => {
    notification.close();
    window.focus();
    window.location.href = "/review";
  };
}

/**
 * Calculate milliseconds until the next scheduled reminder time.
 */
export function msUntilNextReminder(settings: ReminderSettings): number {
  const now = new Date();
  const target = new Date(now);
  target.setHours(settings.hour, settings.minute, 0, 0);

  if (target <= now) {
    // If the time has already passed today, schedule for tomorrow
    target.setDate(target.getDate() + 1);
  }

  return target.getTime() - now.getTime();
}
