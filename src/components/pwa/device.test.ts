import { describe, expect, it } from "vitest";
import { blockedRoute, detectDevice, installRoute } from "./device";

// Real user agents, as each browser sends them.
const UA = {
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  windowsChrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  windowsFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  windowsFirefox145: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macSafari16:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  macEdge:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
  linuxChrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  chromebook:
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  // iPadOS asks for the desktop site: a Mac, with a touch screen.
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macOpera:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
};

describe("detectDevice", () => {
  it.each([
    [UA.windowsEdge, "windows", "edge"],
    [UA.windowsChrome, "windows", "chrome"],
    [UA.windowsFirefox, "windows", "firefox"],
    [UA.macSafari, "mac", "safari"],
    [UA.macChrome, "mac", "chrome"],
    [UA.macEdge, "mac", "edge"],
    [UA.macFirefox, "mac", "firefox"],
    [UA.linuxChrome, "linux", "chrome"],
    [UA.chromebook, "chromeos", "chrome"],
    [UA.androidChrome, "android", "chrome"],
    [UA.androidFirefox, "android", "firefox"],
    [UA.androidSamsung, "android", "samsung"],
    [UA.iphoneSafari, "ios", "safari"],
    [UA.iphoneChrome, "ios", "chrome"],
    [UA.macOpera, "mac", "other"],
  ])("%s", (ua, os, browser) => {
    expect(detectDevice(ua, "", 0)).toMatchObject({ os, browser });
  });

  it("an iPad reports a Mac; its touch screen gives it away", () => {
    expect(detectDevice(UA.ipad, "MacIntel", 5).os).toBe("ios");
    expect(detectDevice(UA.ipad, "MacIntel", 0).os).toBe("mac");
  });

  it("reads Safari's version on a Mac only", () => {
    expect(detectDevice(UA.macSafari).safariVersion).toBe(18);
    expect(detectDevice(UA.macSafari16).safariVersion).toBe(16);
    expect(detectDevice(UA.macChrome).safariVersion).toBeNull();
    expect(detectDevice(UA.iphoneSafari).safariVersion).toBeNull();
  });
});

describe("installRoute", () => {
  const route = (ua: string, platform = "", touch = 0) => installRoute(detectDevice(ua, platform, touch));

  it("gives each browser its own steps", () => {
    expect(route(UA.windowsEdge)).toBe("chromium-desktop");
    expect(route(UA.windowsChrome)).toBe("chromium-desktop");
    expect(route(UA.macChrome)).toBe("chromium-desktop");
    expect(route(UA.macEdge)).toBe("chromium-desktop");
    expect(route(UA.linuxChrome)).toBe("chromium-desktop");
    expect(route(UA.chromebook)).toBe("chromium-desktop");
    expect(route(UA.macSafari)).toBe("mac-safari");
    expect(route(UA.iphoneSafari)).toBe("ios");
    expect(route(UA.iphoneChrome)).toBe("ios");
    expect(route(UA.ipad, "MacIntel", 5)).toBe("ios");
    expect(route(UA.androidChrome)).toBe("android");
    expect(route(UA.androidSamsung)).toBe("android");
    expect(route(UA.androidFirefox)).toBe("android");
  });

  it("Safari before 17 has no Add to Dock", () => {
    expect(route(UA.macSafari16)).toBe("mac-safari-old");
  });

  it("Firefox 143 and later on Windows adds it to the taskbar", () => {
    expect(route(UA.windowsFirefox145)).toBe("firefox-windows");
    expect(detectDevice(UA.windowsFirefox145).firefoxVersion).toBe(145);
  });

  it("Firefox elsewhere, or older on Windows, can't install, and says so", () => {
    expect(route(UA.windowsFirefox)).toBe("firefox-desktop");
    expect(route(UA.macFirefox)).toBe("firefox-desktop");
  });

  it("shows nothing where we have no steps to stand behind", () => {
    expect(route(UA.macOpera)).toBe("none");
    expect(route("curl/8.0")).toBe("none");
  });
});

describe("blockedRoute", () => {
  const route = (ua: string, installed: boolean) => blockedRoute(detectDevice(ua), installed);

  it("sends an app added from Safari to the system's settings", () => {
    expect(route(UA.iphoneSafari, true)).toBe("ios-app");
    expect(route(UA.macSafari, true)).toBe("mac-dock-app");
  });

  it("sends Safari in a window to Safari's own settings", () => {
    expect(route(UA.macSafari, false)).toBe("mac-safari");
  });

  it("sends Chrome and Edge to the site's settings, installed or not", () => {
    expect(route(UA.windowsEdge, true)).toBe("chromium-desktop");
    expect(route(UA.macChrome, false)).toBe("chromium-desktop");
  });

  it("covers Firefox and Android", () => {
    expect(route(UA.windowsFirefox, false)).toBe("firefox-desktop");
    expect(route(UA.androidChrome, true)).toBe("android");
  });
});
