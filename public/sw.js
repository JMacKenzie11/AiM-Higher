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
// Push reminders (Instruction 2) will add a push handler here.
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
