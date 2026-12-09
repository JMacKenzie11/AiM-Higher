"use client";

import { useEffect } from "react";
import { listenForInstallPrompt } from "./install-prompt";

// Registers the installed app's service worker (public/sw.js) once the
// page has loaded, so it never competes with the page for the network.
// Also starts listening for the browser's install offer
// (install-prompt.ts). Renders nothing. Mounted in the (app) and portal layouts: the pages a
// signed-in person installs from.
export function RegisterServiceWorker() {
  useEffect(() => {
    listenForInstallPrompt();
    if (!("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // No worker means no offline page and no install on some
        // browsers; the app itself works the same. Nothing to tell
        // the person.
      });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);
  return null;
}
