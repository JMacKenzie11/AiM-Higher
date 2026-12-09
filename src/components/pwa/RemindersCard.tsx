"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui/ui.module.css";
import styles from "./InstallCard.module.css";
import { reminderStateAction, removeReminderSubscriptionAction, sendTestReminderAction } from "@/lib/push/actions";
import { currentSubscription, reminderSupport, subscribeThisDevice } from "./reminders-client";

// "Reminders", on /profile (Jason, 2026-12-08). One switch for now,
// since there is one kind of reminder: a weekday reminder at 8:00 when
// a commitment is due today or still open from yesterday
// (lib/push/daily-reminder.ts). On per device: turning it on here
// subscribes this browser; Turn off removes this browser only.
//
// Never asks for permission on its own: only when the person presses
// Turn on reminders. On an iPhone or iPad without AiMS-HQ on the home
// screen it explains that the app comes first.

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

  useEffect(() => {
    let live = true;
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
          Notifications are blocked for {appName} in this browser. Allow them in the browser&rsquo;s settings for this
          site, then come back here to turn reminders on.
        </p>
      ) : (
        <p className={styles.text}>This browser can&rsquo;t show reminders. Try Chrome, Edge, Firefox or Safari.</p>
      )}
      {note ? (
        <p className={styles.text} role="status">
          {note}
        </p>
      ) : null}
    </section>
  );
}
