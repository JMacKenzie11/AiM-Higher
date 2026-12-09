"use client";

import { useEffect } from "react";
import { listenForInstallPrompt } from "./install-prompt";

// Registers the installed app's service worker (public/sw.js) once the
// page has loaded, so it never competes with the page for the network.
// Also starts listening for the browser's install offer
// (install-prompt.ts), and goes where a tapped reminder asks
// ("aims-open" from public/sw.js; it tells the worker it is ready, in
// case the tap is what started the app). Renders nothing. Mounted in the (app) and portal layouts: the pages a
// signed-in person installs from.
export function RegisterServiceWorker() {
  useEffect(() => {
    listenForInstallPrompt();
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const target = reminderTarget(e.data, window.location);
      if (target) window.location.assign(target);
    };
    sw.addEventListener("message", onMessage);
    sw.startMessages();
    sw.ready
      .then((reg) => (sw.controller ?? reg.active)?.postMessage({ type: "aims-ready" }))
      .catch(() => {});
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // No worker means no offline page and no install on some
        // browsers; the app itself works the same. Nothing to tell
        // the person.
      });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => {
      window.removeEventListener("load", register);
      sw.removeEventListener("message", onMessage);
    };
  }, []);
  return null;
}

// Where an "aims-open" message from the worker should take this page:
// an address in this app other than the one already showing, else null.
export function reminderTarget(
  data: unknown,
  here: { origin: string; pathname: string; search: string },
): string | null {
  const d = data as { type?: unknown; url?: unknown } | null;
  if (!d || d.type !== "aims-open" || typeof d.url !== "string") return null;
  let u: URL;
  try {
    u = new URL(d.url, here.origin);
  } catch {
    return null;
  }
  if (u.origin !== here.origin) return null;
  if (u.pathname + u.search === here.pathname + here.search) return null;
  return u.href;
}
