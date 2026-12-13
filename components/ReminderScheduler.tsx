"use client";

import { useEffect, useRef } from "react";
import { storage } from "@/lib/storage/indexeddb";
import {
  getReminderSettings,
  canNotify,
  sendReminderNotification,
  msUntilNextReminder,
} from "@/lib/notifications";

export function ReminderScheduler() {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const settings = getReminderSettings();
    if (!settings.enabled) return;

    async function checkAndNotify() {
      if (!canNotify()) return;

      try {
        const dueWords = await storage.getDueWords();
        if (dueWords.length === 0) return;

        const sampleWords = dueWords.map((w) => w.word);
        sendReminderNotification(dueWords.length, sampleWords);
      } catch {
        // Ignore storage errors
      }
    }

    function scheduleNext() {
      if (timerRef.current) clearTimeout(timerRef.current);

      const settings = getReminderSettings();
      if (!settings.enabled) return;

      const ms = msUntilNextReminder(settings);

      timerRef.current = setTimeout(() => {
        checkAndNotify();
        // After firing, reschedule for the next day
        scheduleNext();
      }, ms);
    }

    // Also check on page visibility change (when user comes back to the tab)
    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        checkAndNotify();
        // Reschedule in case the timer missed while tab was hidden
        scheduleNext();
      }
    }

    scheduleNext();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return null;
}
