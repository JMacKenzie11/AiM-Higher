// Which device and browser this is, read from the user agent, so the
// install card and the Reminders card can give the steps for the one
// in front of the person (Jason, 2026-12-09) and not a list of every
// browser's. Pure, so each case is tested (device.test.ts).
//
// iPadOS reports itself as a Mac: a "Mac" with a touch screen is an
// iPad. Brave, Vivaldi and other Chromium browsers say "Chrome" and
// get Chrome's steps, which are theirs too.

export type Os = "ios" | "android" | "mac" | "windows" | "chromeos" | "linux" | "other";
export type Browser = "safari" | "chrome" | "edge" | "firefox" | "samsung" | "other";

export type Device = {
  os: Os;
  browser: Browser;
  // Safari's own version on a Mac ("Version/17.1"), for Add to Dock,
  // which arrived with Safari 17 (macOS Sonoma). Null elsewhere.
  safariVersion: number | null;
  // Firefox's version ("Firefox/143.0"): on Windows, 143 and later add
  // a site to the taskbar as a web app. Null elsewhere.
  firefoxVersion: number | null;
};

export function detectDevice(ua: string, platform = "", touchPoints = 0): Device {
  const os: Os =
    /iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && touchPoints > 1)
      ? "ios"
      : /Android/.test(ua)
        ? "android"
        : /CrOS/.test(ua)
          ? "chromeos"
          : /Macintosh|Mac OS X/.test(ua)
            ? "mac"
            : /Windows/.test(ua)
              ? "windows"
              : /Linux|X11/.test(ua)
                ? "linux"
                : "other";
  const browser: Browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "edge"
    : /SamsungBrowser\//.test(ua)
      ? "samsung"
      : /Firefox\/|FxiOS\//.test(ua)
        ? "firefox"
        : /OPR\/|Opera/.test(ua)
          ? "other"
          : /Chrome\/|CriOS\/|Chromium\//.test(ua)
            ? "chrome"
            : /Safari\//.test(ua)
              ? "safari"
              : "other";
  const v = os === "mac" && browser === "safari" ? /Version\/(\d+)/.exec(ua) : null;
  const f = browser === "firefox" ? /Firefox\/(\d+)/.exec(ua) : null;
  return { os, browser, safariVersion: v ? Number(v[1]) : null, firefoxVersion: f ? Number(f[1]) : null };
}

// What the install card shows.
//   ios               Share, then Add to Home Screen (any iPhone browser)
//   mac-safari        File, then Add to Dock
//   mac-safari-old    Safari before 17: no Add to Dock; use Chrome or Edge
//   chromium-desktop  Chrome or Edge on a computer: the button when the
//                     browser has offered the install, else its address
//                     bar icon or its menu
//   android           the button, else the browser's menu
//   firefox-windows   Firefox 143+ on Windows: the address bar's web
//                     apps icon, then Add to taskbar (Mozilla's
//                     "Use web apps in Firefox for Windows")
//   firefox-desktop   Firefox elsewhere on a computer, or older: it
//                     can't install; Chrome or Edge can
//   none              nothing: steps we can't stand behind
export type InstallRoute =
  | "ios"
  | "mac-safari"
  | "mac-safari-old"
  | "chromium-desktop"
  | "android"
  | "firefox-windows"
  | "firefox-desktop"
  | "none";

const COMPUTER: Os[] = ["mac", "windows", "chromeos", "linux"];

export function installRoute(d: Device): InstallRoute {
  if (d.os === "ios") return "ios";
  if (d.os === "android") return "android";
  if (d.os === "mac" && d.browser === "safari") return (d.safariVersion ?? 17) >= 17 ? "mac-safari" : "mac-safari-old";
  if (COMPUTER.includes(d.os) && (d.browser === "chrome" || d.browser === "edge")) return "chromium-desktop";
  if (d.os === "windows" && d.browser === "firefox" && (d.firefoxVersion ?? 0) >= 143) return "firefox-windows";
  if (COMPUTER.includes(d.os) && d.browser === "firefox") return "firefox-desktop";
  return "none";
}

// Where to switch notifications back on once they are blocked. The
// browser's own setting for the site, except where the app installed
// from Safari (an iPhone's home screen, a Mac's Dock) has its own
// entry in the system's Notifications settings.
export type BlockedRoute =
  | "ios-app"
  | "mac-dock-app"
  | "mac-safari"
  | "chromium-desktop"
  | "firefox-desktop"
  | "android"
  | "other";

export function blockedRoute(d: Device, installed: boolean): BlockedRoute {
  if (d.os === "ios") return "ios-app";
  if (d.os === "android") return "android";
  if (d.os === "mac" && d.browser === "safari") return installed ? "mac-dock-app" : "mac-safari";
  if (COMPUTER.includes(d.os) && (d.browser === "chrome" || d.browser === "edge")) return "chromium-desktop";
  if (COMPUTER.includes(d.os) && d.browser === "firefox") return "firefox-desktop";
  return "other";
}

// "Google Chrome", "Microsoft Edge": the names the system's
// Notifications settings list them under.
export function browserName(b: Browser): string {
  return b === "edge"
    ? "Microsoft Edge"
    : b === "chrome"
      ? "Google Chrome"
      : b === "firefox"
        ? "Firefox"
        : b === "safari"
          ? "Safari"
          : b === "samsung"
            ? "Samsung Internet"
            : "your browser";
}
