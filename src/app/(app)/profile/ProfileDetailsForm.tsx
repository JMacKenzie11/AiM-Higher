"use client";

import { useActionState } from "react";
import {
  updateProfileAction,
  type ProfileResult,
} from "@/lib/people/actions";
import guided from "@/components/ui/guided.module.css";
import styles from "./profile.module.css";
import type { Role } from "@/lib/types";

const INITIAL: ProfileResult = { ok: false, message: "" };

// Self-edit: name + position. Role is submitted as the caller's current
// role (server action re-validates it). Self can't change their own role
// per Section 5 — the RLS policy profiles_update_self already enforces this.

export function ProfileDetailsForm({
  id,
  fullName,
  position,
  role,
}: {
  id: string;
  fullName: string;
  position: string;
  // The shared Role union, not a copy of it. The copy fell out of
  // date the day portfolio_admin was added.
  role: Role;
}) {
  const [state, formAction, pending] = useActionState<ProfileResult, FormData>(
    updateProfileAction,
    INITIAL
  );

  const errorMessage =
    state && "ok" in state && !state.ok && state.message ? state.message : null;
  const success = state && "ok" in state && state.ok && !pending;

  return (
    <form action={formAction} className={guided.steps}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="role" value={role} />

      <div className={guided.step}>
        <label htmlFor="profile-name" className={guided.stepLabel}>
          Full name
        </label>
        <p className={guided.stepHint}>How your name shows to your team.</p>
        <input
          id="profile-name"
          name="full_name"
          required
          defaultValue={fullName}
          className={styles.input}
          disabled={pending}
        />
      </div>

      <div className={guided.step}>
        <label htmlFor="profile-position" className={guided.stepLabel}>
          Position
        </label>
        <p className={guided.stepHint}>Your job title.</p>
        <input
          id="profile-position"
          name="position"
          defaultValue={position}
          className={styles.input}
          placeholder="Your job title"
          disabled={pending}
        />
      </div>

      {errorMessage ? (
        <p role="alert" className={styles.errorMessage}>
          {errorMessage}
        </p>
      ) : null}

      {success ? (
        <p role="status" className={styles.successMessage}>
          Saved.
        </p>
      ) : null}

      <div className={styles.submitRow}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pending}
        >
          {pending ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
