"use client";

import { useEffect } from "react";

// Goes where a tapped reminder asks ("aims-open" from public/sw.js),
// and tells the worker this page is ready, in case the tap is what
// started the app. In the root layout, so a window showing any page of
// the app (sign-in and the public pages included) answers: the worker
// picks whichever app window is open (PR #744 review). Renders nothing.
export function OpenFromReminder() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const target = reminderTarget(e.data, window.location);
      if (target) window.location.assign(target);
    };
    sw.addEventListener("message", onMessage);
    sw.startMessages();
    // Only where a worker already controls this site: ready never
    // settles where none was registered, and this must not register one.
    if (sw.controller) sw.controller.postMessage({ type: "aims-ready" });
    return () => sw.removeEventListener("message", onMessage);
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
