"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui/ui.module.css";
import styles from "./InstallCard.module.css";
import { reminderStateAction, removeReminderSubscriptionAction, sendTestReminderAction } from "@/lib/push/actions";
import { currentSubscription, reminderSupport, subscribeThisDevice } from "./reminders-client";
import { runningInstalled } from "./install-prompt";
import { blockedRoute, browserName, detectDevice, type Device } from "./device";

// "Reminders", on /profile (Jason, 2026-12-08). One switch for now,
// since there is one kind of reminder: a weekday reminder at 8:00 when
// a commitment is due today or still open from yesterday
// (lib/push/daily-reminder.ts). On per device: turning it on here
// subscribes this browser; Turn off removes this browser only.
//
// Never asks for permission on its own: only when the person presses
// Turn on reminders. On an iPhone or iPad without AiMS-HQ on the home
// screen it explains that the app comes first.
//
// Blocked, it says where to allow them again on this device and
// browser (Jason, 2026-12-09; device.ts). After a test it says where
// the system's own switch is, since a browser allowed to notify can
// still be silenced by Windows, macOS or a Focus.

type State =
  | { kind: "loading" }
  | { kind: "needs-home-screen" }
  | { kind: "unsupported" }
  | { kind: "blocked" }
  | { kind: "off" }
  | { kind: "on" };

export function RemindersCard({ appName, publicKey }: { appName: string; publicKey: string | null }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [tested, setTested] = useState(false);
  const [device, setDevice] = useState<{ device: Device; installed: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    setDevice({
      device: detectDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints),
      installed: runningInstalled(),
    });
    (async () => {
      const support = reminderSupport();
      if (support !== "supported") return live && setState({ kind: support });
      if (Notification.permission === "denied") return live && setState({ kind: "blocked" });
      const sub = await currentSubscription().catch(() => null);
      const on = sub ? (await reminderStateAction(sub.endpoint)).on : false;
      if (live) setState({ kind: on ? "on" : "off" });
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!publicKey || state.kind === "loading") return null;

  const turnOn = async () => {
    setBusy(true);
    setNote(null);
    const r = await subscribeThisDevice(publicKey);
    if (r.ok) setState({ kind: "on" });
    else if (r.blocked) setState({ kind: "blocked" });
    else if (r.message) setNote(r.message);
    setBusy(false);
  };

  const turnOff = async () => {
    setBusy(true);
    setNote(null);
    try {
      const sub = await currentSubscription();
      if (sub) {
        const r = await removeReminderSubscriptionAction(sub.endpoint);
        if (!r.ok) return setNote(r.message);
        await sub.unsubscribe().catch(() => {});
      }
      setState({ kind: "off" });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    const r = await sendTestReminderAction();
    setNote(r.ok ? "Test sent. It should arrive in a few seconds." : r.message);
    setTested(r.ok);
    setBusy(false);
  };

  return (
    <section className={styles.card} aria-labelledby="reminders">
      <h2 id="reminders">Reminders</h2>
      <p className={styles.text}>
        One reminder at 8:00 on weekdays when you have a commitment due today or one still open from yesterday, with
        everything you have open. Tap it to open your commitments.
      </p>

      {state.kind === "on" ? (
        <>
          <p className={styles.status} role="status">
            Reminders are on for this device.
          </p>
          <div className={styles.actions}>
            <button type="button" className={`${ui.btn} ${ui.btnPrimary}`} onClick={test} disabled={busy}>
              Send a test reminder
            </button>
            <button type="button" className={`${ui.btn} ${ui.btnGhost}`} onClick={turnOff} disabled={busy}>
              Turn off
            </button>
          </div>
        </>
      ) : state.kind === "off" ? (
        <div className={styles.actions}>
          <button type="button" className={`${ui.btn} ${ui.btnPrimary}`} onClick={turnOn} disabled={busy}>
            Turn on reminders
          </button>
        </div>
      ) : state.kind === "needs-home-screen" ? (
        <p className={styles.text}>
          On an iPhone or iPad, reminders need {appName} on your home screen first. In Safari, tap <strong>Share</strong>,
          then <strong>Add to Home Screen</strong>. Open {appName} from its icon, sign in, and turn reminders on here.
        </p>
      ) : state.kind === "blocked" ? (
        <p className={styles.text}>
          Notifications are blocked for {appName} here. {device ? <AllowAgain {...device} appName={appName} /> : null}{" "}
          Then reload this page and turn reminders on.
        </p>
      ) : (
        <p className={styles.text}>This browser can&rsquo;t show reminders. Try Chrome, Edge, Firefox or Safari.</p>
      )}
      {note ? (
        <p className={styles.text} role="status">
          {note}
        </p>
      ) : null}
      {tested && state.kind === "on" && device ? (
        <p className={styles.text}>
          Nothing arrived? <SystemSwitch {...device} appName={appName} /> Do Not Disturb or a Focus also holds
          reminders back.
        </p>
      ) : null}
    </section>
  );
}

// Where to allow notifications again once they are blocked.
function AllowAgain({ device, installed, appName }: { device: Device; installed: boolean; appName: string }) {
  const host = typeof window === "undefined" ? "this site" : window.location.host;
  switch (blockedRoute(device, installed)) {
    case "ios-app":
      return (
        <>
          Open <strong>Settings</strong>, then <strong>Notifications</strong>, then <strong>{appName}</strong>, and switch on{" "}
          <strong>Allow Notifications</strong>.
        </>
      );
    case "mac-dock-app":
      return (
        <>
          Open <strong>System Settings</strong>, then <strong>Notifications</strong>, then <strong>{appName}</strong>,
          and switch on <strong>Allow notifications</strong>.
        </>
      );
    case "mac-safari":
      return (
        <>
          In Safari&rsquo;s menu bar, choose <strong>Safari</strong>, then <strong>Settings</strong>, then{" "}
          <strong>Websites</strong>, then <strong>Notifications</strong>, and set {host} to <strong>Allow</strong>.
        </>
      );
    case "chromium-desktop":
      return (
        <>
          {installed ? (
            <>
              Open {host} in {browserName(device.browser)} (the app uses the same setting),
            </>
          ) : (
            <>In this window,</>
          )}{" "}
          click the icon at the left of the web address, then <strong>Site settings</strong>, and set{" "}
          <strong>Notifications</strong> to <strong>Allow</strong>.
        </>
      );
    case "firefox-desktop":
      return (
        <>
          Click the icon at the left of the web address, and clear <strong>Blocked</strong> beside{" "}
          <strong>Send notifications</strong> with its &times;.
        </>
      );
    case "android":
      return installed ? (
        <>
          Press and hold the {appName} icon, then <strong>App info</strong>, then <strong>Notifications</strong>, and
          switch them on.
        </>
      ) : (
        <>
          Tap the icon at the left of the web address, then <strong>Permissions</strong>, and switch on{" "}
          <strong>Notifications</strong>.
        </>
      );
    default:
      return <>Allow them in your browser&rsquo;s settings for {host}.</>;
  }
}

// The system's own switch for notifications, which can silence a
// browser that is allowed to notify.
function SystemSwitch({ device, installed, appName }: { device: Device; installed: boolean; appName: string }) {
  const from = device.os === "mac" && device.browser === "safari" && installed ? appName : browserName(device.browser);
  switch (device.os) {
    case "ios":
      return (
        <>
          Check <strong>Settings</strong>, then <strong>Notifications</strong>, then <strong>{appName}</strong>.
        </>
      );
    case "mac":
      return (
        <>
          Check <strong>System Settings</strong>, then <strong>Notifications</strong>, then <strong>{from}</strong>.
        </>
      );
    case "windows":
      return (
        <>
          Check <strong>Settings</strong>, then <strong>System</strong>, then <strong>Notifications</strong>, and that{" "}
          <strong>{from}</strong> is on.
        </>
      );
    case "android":
      return (
        <>
          Check <strong>Settings</strong>, then <strong>Apps</strong>, then <strong>{from}</strong>, then{" "}
          <strong>Notifications</strong>.
        </>
      );
    default:
      return <>Check that your computer allows notifications from {from}.</>;
  }
}
