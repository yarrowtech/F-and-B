/* =========================================================
   PUSH SERVICE WORKER
   Receives web-push messages and shows a notification even
   when no tab of the app is open.
========================================================= */

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

/* ---------- Offline app cache (API calls are never cached) ---------- */
const APP_CACHE = "app-shell-v1";

const cacheApp = async () => {
  const list = await fetch("/precache.json", { cache: "no-store" }).then((res) => res.json());
  const wanted = [...new Set(["/index.html", "/manifest.webmanifest", "/favicon.png", ...list])];
  const cache = await caches.open(APP_CACHE);
  await Promise.all(
    wanted.map(async (url) => {
      if (url.startsWith("/assets/") && (await cache.match(url))) return;
      await cache.add(new Request(url, { cache: "reload" }));
    })
  );
  // Drop files left over from older builds.
  const keep = new Set(wanted);
  for (const request of await cache.keys()) {
    if (!keep.has(new URL(request.url).pathname)) await cache.delete(request);
  }
};

self.addEventListener("message", (event) => {
  if (event.data === "cache-app") event.waitUntil(cacheApp().catch(() => {}));
});

// Network first; the cached copy is used only when the network fails.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api") || url.pathname.startsWith("/socket.io")) return;

  const fallback = request.mode === "navigate" ? "/index.html" : url.pathname;
  event.respondWith(
    fetch(request).catch(async () => (await caches.match(fallback)) || Response.error())
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: "Notification", body: event.data ? event.data.text() : "" };
  }

  const title = data.title || "Notification";
  const options = {
    body: data.body || "",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    icon: "/favicon.png",
    data: { url: data.url || "/" },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if ("focus" in client) {
            client.navigate(targetUrl);
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
