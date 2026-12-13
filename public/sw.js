const CACHE_NAME = "ai-vocab-v8";
const APP_SHELL = [
  "/",
  "/add",
  "/review",
  "/settings",
  "/capture",
  "/inbox",
  "/stats",
  "/quiz",
  "/reader",
  "/manifest.json",
];

self.addEventListener("install", (event) => {
  // 页面预缓存可能因未登录被 302 到 /login；失败不应阻断 SW 安装（静态资源仍可离线）
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(APP_SHELL).catch(() => undefined)
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never cache API calls
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(event.request));
    return;
  }

  // Never cache Next.js RSC (React Server Components) requests —
  // these are client-side navigations that must reach the dev server
  if (event.request.headers.get("RSC") === "1") {
    event.respondWith(fetch(event.request));
    return;
  }

  // Network-first for full page navigations
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(() => caches.match("/"))
    );
    return;
  }

  // Cache-first for static assets (JS, CSS, images, fonts etc.)
  event.respondWith(
    caches.match(event.request).then(
      (cached) => cached ?? fetch(event.request).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      })
    )
  );
});

// Handle notification clicks — navigate to review page
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      // If a window is already open, focus it and navigate to /review
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && "focus" in client) {
          client.focus();
          client.postMessage({ type: "NAVIGATE", url: "/review" });
          return;
        }
      }
      // Otherwise open a new window
      if (clients.openWindow) {
        clients.openWindow("/review");
      }
    })
  );
});
