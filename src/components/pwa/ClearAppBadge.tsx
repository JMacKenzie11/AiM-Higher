"use client";

import { useEffect } from "react";

// Opening the app, or coming back to it, clears the number a reminder
// put on its icon (public/sw.js). It said "something is waiting"; once
// you are in the app you have seen it. Commitments-only until
// 2026-12-08, which left a Dock badge up after the commitment was
// closed somewhere else. Mounted in the (app) layout. Renders nothing;
// does nothing where there is no badge.
export function ClearAppBadge() {
  useEffect(() => {
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    const clear = () => {
      if (document.visibilityState === "visible") nav.clearAppBadge?.().catch(() => {});
    };
    clear();
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, []);
  return null;
}
