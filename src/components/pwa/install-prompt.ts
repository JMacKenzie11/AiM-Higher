// Chrome and Edge offer the install as an event, once, early: often
// before the person has reached /profile, where the install card is.
// So it is caught from the first page (RegisterServiceWorker, mounted
// in every signed-in layout) and held here until the card asks for it.

export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let held: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
let listening = false;

export function listenForInstallPrompt(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    // Stops the browser's own mini-bar: the card is the one place the
    // install is offered (Jason, 2026-12-08: nothing uninvited).
    e.preventDefault();
    held = e as InstallPromptEvent;
    listeners.forEach((l) => l());
  });
  window.addEventListener("appinstalled", () => {
    held = null;
    listeners.forEach((l) => l());
  });
}

export function heldInstallPrompt(): InstallPromptEvent | null {
  return held;
}

export function onInstallPromptChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearInstallPrompt(): void {
  held = null;
  listeners.forEach((l) => l());
}

// Running as the installed app already: nothing to offer.
export function runningInstalled(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

// Where the install comes from. iPadOS reports itself as a Mac, so a
// "Mac" with a touch screen is an iPad.
export type InstallRoute = "prompt" | "ios" | "mac-safari" | "none";

export function installRoute(ua: string, platform: string, touchPoints: number, hasPrompt: boolean): InstallRoute {
  if (hasPrompt) return "prompt";
  const ios = /iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && touchPoints > 1);
  if (ios) return "ios";
  const macSafari = /Macintosh/.test(ua) && /Version\/\d+.*Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox/.test(ua);
  if (macSafari) return "mac-safari";
  return "none";
}
