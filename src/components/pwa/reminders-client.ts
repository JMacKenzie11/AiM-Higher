import { removeReminderSubscriptionAction, saveReminderSubscriptionAction } from "@/lib/push/actions";
import { runningInstalled } from "./install-prompt";

// The browser's half of reminders (lib/push): whether this browser can
// get them, subscribing it, and forgetting it.

export type ReminderSupport = "supported" | "needs-home-screen" | "unsupported";

export function reminderSupport(): ReminderSupport {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // On an iPhone or iPad, web push exists only for an app on the home
  // screen (iOS 16.4 and later).
  if (ios && !runningInstalled()) return "needs-home-screen";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  return "supported";
}

// "iPhone", "Chrome on Mac": for the person's own list of devices.
export function deviceLabel(ua = navigator.userAgent): string {
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux|CrOS/.test(ua) ? "Linux" : "Computer";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  return browser && device !== "iPhone" && device !== "iPad" ? `${browser} on ${device}` : device;
}

export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager?.getSubscription()) ?? null;
}

// Signing out: this device stops getting the person's reminders, so a
// shared computer never shows them to whoever signs in next. Never
// holds sign-out up for more than two seconds.
export async function forgetReminderDevice(): Promise<void> {
  const work = (async () => {
    const sub = await currentSubscription();
    if (!sub) return;
    await removeReminderSubscriptionAction(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  })().catch(() => {});
  await Promise.race([work, new Promise((r) => setTimeout(r, 2000))]);
}

// Turning reminders on for this browser: asks for permission (only
// ever from a button press), subscribes through the service worker
// with the server's public key, and saves it for the person.
export async function subscribeThisDevice(
  publicKey: string
): Promise<{ ok: true } | { ok: false; blocked?: boolean; message?: string }> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { ok: false, blocked: permission === "denied" };
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
    const json = sub.toJSON();
    return await saveReminderSubscriptionAction({
      endpoint: sub.endpoint,
      p256dh: json.keys?.p256dh ?? "",
      auth: json.keys?.auth ?? "",
      deviceLabel: deviceLabel(),
    });
  } catch {
    return { ok: false, message: "Couldn't turn reminders on in this browser. Try again." };
  }
}
