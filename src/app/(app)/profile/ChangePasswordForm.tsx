"use client";

import { useActionState, useState } from "react";
import {
  setNewPasswordAction,
  type AuthActionResult,
} from "@/lib/auth/actions";
import guided from "@/components/ui/guided.module.css";
import styles from "./profile.module.css";

export function ChangePasswordForm() {
  const [state, formAction, pending] = useActionState<
    AuthActionResult | undefined,
    FormData
  >(setNewPasswordAction, undefined);
  const [showPassword, setShowPassword] = useState(false);

  const errorMessage = state && !state.ok ? state.message : null;
  const success = state?.ok === true && !pending;

  return (
    <form action={formAction} className={guided.steps}>
      <div className={guided.step}>
        <label htmlFor="current-password" className={guided.stepLabel}>
          Current password
        </label>
        <p className={guided.stepHint}>To confirm it is you.</p>
        <input
          id="current-password"
          name="current_password"
          type={showPassword ? "text" : "password"}
          autoComplete="current-password"
          required
          className={styles.input}
          disabled={pending}
        />
      </div>

      <div className={guided.step}>
        <label htmlFor="new-password" className={guided.stepLabel}>
          New password
        </label>
        <p className={guided.stepHint}>Choose one you do not use anywhere else.</p>
        <div className={styles.passwordWrap}>
          <input
            id="new-password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            minLength={8}
            required
            className={styles.input}
            disabled={pending}
          />
          <button
            type="button"
            className={styles.reveal}
            onClick={() => setShowPassword((prev) => !prev)}
            aria-pressed={showPassword}
            aria-label={showPassword ? "Hide password" : "Show password"}
            disabled={pending}
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
      </div>

      <div className={guided.step}>
        <label htmlFor="new-password-confirm" className={guided.stepLabel}>
          Confirm new password
        </label>
        <p className={guided.stepHint}>Type it again to be sure.</p>
        <input
          id="new-password-confirm"
          name="confirm"
          type={showPassword ? "text" : "password"}
          autoComplete="new-password"
          minLength={8}
          required
          className={styles.input}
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
          Password updated.
        </p>
      ) : null}

      <div className={styles.submitRow}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pending}
        >
          {pending ? "Saving…" : "Update password"}
        </button>
      </div>
    </form>
  );
}
