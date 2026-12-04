"use client";

import { useState, useTransition } from "react";
import { setInstanceBrandAction } from "@/lib/brand/brand-actions";
import type { Brand } from "@/lib/brand/instance-brand";
import styles from "./dashboard.module.css";

// The SOAR demo switch (0339). Flipping it reloads the page so the
// whole app, sidebar included, redraws in the new look at once.
export function BrandSwitch({ initial }: { initial: Brand }) {
  const [brand, setBrand] = useState<Brand>(initial);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const on = brand === "soar";

  function flip() {
    const next: Brand = on ? "aims" : "soar";
    start(async () => {
      const result = await setInstanceBrandAction(next);
      setMessage(result.message);
      if (result.ok) {
        setBrand(next);
        window.location.reload();
      }
    });
  }

  return (
    <div className={styles.brandSwitchRow}>
      <label className={styles.brandSwitchLabel}>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={pending}
          onChange={flip}
          aria-describedby="brand-switch-help"
        />
        <span>Show SOAR branding on this instance</span>
      </label>
      <p id="brand-switch-help" className={styles.brandSwitchHelp}>
        SOAR colours and logo for everyone on this instance, and the coach is called SOAR-In. Turn it off to go back to AiMS.
      </p>
      {message ? <p role="status" className={styles.brandSwitchHelp}>{message}</p> : null}
    </div>
  );
}
