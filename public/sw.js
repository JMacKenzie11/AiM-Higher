// The installed app's service worker (Jason, 2026-12-08).
//
// What it does, all of it: shows push reminders and opens the page a
// tapped one names (below). That is what an installed app needs a
// worker for.
//
// What it does not do: handle page loads or any other request. It has
// no fetch handler, so every request goes straight to the network as
// if no worker were here (Jason, 2026-12-09). It used to answer page
// loads, passing them on and showing an offline page when the network
// failed; in Safari the worker runs in the page's own process, and when
// that process crashed mid-load the page failed with "Service Worker
// context closed". A failed load now gets the browser's own message.
//
// It keeps nothing on the device. Every page in AiMS-HQ is someone's
// company data behind their sign-in, and every API response is too.
// On activation it deletes any cache an earlier version left (the old
// offline page and icons).
//
// src/lib/pwa/sw.test.ts reads this file and fails if a fetch handler,
// a cache, or a stored response appears.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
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
