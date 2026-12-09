"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui/ui.module.css";
import { reminderPublicKeyAction } from "@/lib/push/actions";
import { currentSubscription, reminderSupport, subscribeThisDevice } from "./reminders-client";
import styles from "./ReminderNudge.module.css";

// The one prompt for reminders outside /profile (Jason, 2026-12-08):
// right after someone adds a commitment of their own, once per browser,
// where reminders could work and nobody has asked yet. Never asks for
// permission by itself; only the button does.

const SHOWN_KEY = "aims-reminder-nudge-shown";

export function ReminderNudge({ show }: { show: boolean }) {
  const [visible, setVisible] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!show) return;
    let live = true;
    (async () => {
      try {
        if (window.localStorage.getItem(SHOWN_KEY)) return;
        if (reminderSupport() !== "supported" || Notification.permission !== "default") return;
        if (await currentSubscription()) return;
        const publicKey = await reminderPublicKeyAction();
        if (!publicKey || !live) return;
        window.localStorage.setItem(SHOWN_KEY, new Date().toISOString());
        setKey(publicKey);
        setVisible(true);
      } catch {
        // No storage, no worker: no prompt.
      }
    })();
    return () => {
      live = false;
    };
  }, [show]);

  if (!visible || !key) return null;

  if (done) {
    return (
      <p className={styles.nudge} role="status">
        {done}
      </p>
    );
  }

  return (
    <div className={styles.nudge} role="status">
      <span>Want a reminder on this device when a commitment is due?</span>
      <button
        type="button"
        className={`${ui.btn} ${ui.btnPrimary}`}
        onClick={async () => {
          const r = await subscribeThisDevice(key);
          setDone(r.ok ? "Reminders are on for this device. You can turn them off on your profile." : r.blocked ? "Notifications are blocked in this browser, so reminders can't be turned on here." : (r.message ?? "Reminders weren't turned on."));
        }}
      >
        Turn on reminders
      </button>
      <button type="button" className={`${ui.btn} ${ui.btnGhost}`} onClick={() => setVisible(false)}>
        Not now
      </button>
    </div>
  );
}
