// The installed app's service worker (Jason, 2026-12-08).
//
// What it does, all of it:
//   - keeps a copy of the offline page and the app icons (PRECACHE),
//   - shows that page when opening a page fails for want of a network.
//
// What it must never do: keep a copy of anything else. Every page in
// AiMS-HQ is someone's company data behind their sign-in, and every API
// response is too, so nothing a person sees is ever written to the
// device. The one cache below holds PRECACHE and nothing more; a fetch
// is answered from it only when the network has already failed, and
// only for a page (a navigation), never for /api, /monitoring or any
// other request, which pass straight through untouched.
//
// src/lib/pwa/sw.test.ts reads this file and fails if a cache.put or a
// second cache name appears, or the PRECACHE list grows beyond the
// offline page and the icons.
//
// Push reminders (lib/push, 0344): the push and notificationclick
// handlers at the end. They show the message the server sent and open
// the page it names; they read and keep nothing.
//
// Bump VERSION when PRECACHE or the offline page changes, so the old
// copy is dropped on the next visit.

const VERSION = "1";
const CACHE = `aims-app-shell-${VERSION}`;
const OFFLINE_PAGE = "/offline.html";
const PRECACHE = [
  OFFLINE_PAGE,
  "/icons/aims-192.png",
  "/icons/aims-512.png",
  "/icons/soar-192.png",
  "/icons/soar-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Pages only. Everything else (API calls, scripts, images, the Sentry
  // tunnel) is left to the browser exactly as if this worker were not
  // here.
  if (request.mode !== "navigate" || request.method !== "GET") return;
  event.respondWith(
    fetch(request).catch(() =>
      caches.match(OFFLINE_PAGE).then((page) => page || Response.error())
    )
  );
});

// ---- Reminders --------------------------------------------------------
//
// The server sends { title, body, url, tag, badge } (lib/push/send.ts).
// One tag for every reminder, so today's replaces yesterday's if it is
// still on the screen. The badge is the number of open commitments due
// today or earlier, on the app icon where the device shows one; opening
// the app clears it (ClearAppBadge).
//
// A tap opens the page the reminder names. An app window that is
// already open is told to go there itself (postMessage, handled in
// OpenFromReminder, on every page): WindowClient.navigate() is missing or refused
// in Safari, and on an iPhone a tap only brought the app forward (Jason,
// 2026-12-08). An app the tap had to start may open at its start page
// instead, so the address is also kept for a minute, for the first page
// that loads to ask for ("aims-ready").

// Only a path in this app: "/x", never "//host".
function appPath(url) {
  return typeof url === "string" && url.charAt(0) === "/" && url.charAt(1) !== "/" && url.charAt(1) !== "\\" ? url : null;
}

const ICON = "/icons/aims-192.png";

self.addEventListener("push", (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = {};
  }
  const title = typeof msg.title === "string" && msg.title ? msg.title : "AiMS-HQ";
  const url = appPath(msg.url) || "/commitments?owner=me";
  const shown = self.registration.showNotification(title, {
    body: typeof msg.body === "string" ? msg.body : "",
    icon: ICON,
    badge: ICON,
    tag: typeof msg.tag === "string" ? msg.tag : "aims-reminder",
    renotify: true,
    data: { url },
  });
  const badge =
    typeof msg.badge === "number" && "setAppBadge" in self.navigator
      ? (msg.badge > 0 ? self.navigator.setAppBadge(msg.badge) : self.navigator.clearAppBadge()).catch(() => {})
      : Promise.resolve();
  event.waitUntil(Promise.all([shown, badge]));
});

let pendingOpen = null;

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = appPath(event.notification.data && event.notification.data.url) || "/commitments?owner=me";
  const target = new URL(path, self.location.origin).href;
  pendingOpen = { url: target, at: Date.now() };
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(target);
      open.postMessage({ type: "aims-open", url: target });
      return open.focus().catch(() => {});
    })
  );
});

self.addEventListener("message", (event) => {
  if (!event.data || event.data.type !== "aims-ready" || !event.source) return;
  const pending = pendingOpen;
  pendingOpen = null;
  if (pending && Date.now() - pending.at < 60000) {
    event.source.postMessage({ type: "aims-open", url: pending.url });
  }
});
