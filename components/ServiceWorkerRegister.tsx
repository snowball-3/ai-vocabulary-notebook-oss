"use client";

import { useEffect } from "react";

const IS_PROD = process.env.NODE_ENV === "production";

/**
 * PWA Service Worker 注册。
 *
 * 重要：
 * - 只在生产环境注册。开发环境注册 SW 会把旧的静态资源/页面缓存下来，
 *   与 dev server 的新产物混用，典型症状是「样式错乱 + hydration 报错」。
 * - 开发环境会主动反注册旧 SW 并清空 Cache Storage（自愈），避免上一条的历史残留。
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    if (!IS_PROD) {
      void (async () => {
        try {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.map((registration) => registration.unregister()));
          if (typeof caches !== "undefined") {
            const keys = await caches.keys();
            await Promise.all(keys.map((key) => caches.delete(key)));
          }
        } catch {
          // 清理失败不影响开发；刷新页面会再次尝试
        }
      })();
      return;
    }

    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    };
    if (document.readyState === "complete") {
      register();
    } else {
      window.addEventListener("load", register, { once: true });
    }
  }, []);

  return null;
}
