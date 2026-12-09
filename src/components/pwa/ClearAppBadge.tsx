"use client";

import { useEffect } from "react";

// Opening Commitments clears the number a reminder put on the app icon
// (public/sw.js). Renders nothing; does nothing where there is no badge.
export function ClearAppBadge() {
  useEffect(() => {
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    nav.clearAppBadge?.().catch(() => {});
  }, []);
  return null;
}
