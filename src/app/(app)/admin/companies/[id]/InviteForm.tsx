"use client";

import { useActionState } from "react";
import { createUserAction, type UserActionResult } from "@/lib/auth/users";
import { useStayOpenForm } from "@/lib/hooks/use-stay-open-form";
import { ConfirmationChip } from "@/components/ui/ConfirmationChip";
import guidedStyles from "@/components/ui/guided.module.css";
import styles from "../admin.module.css";

// Add a user to a company. The person can be created without sending
// the invite email — admins can pre-stage the roster, assign work,
// then send the invite when they're ready. Strengths + superpowers
// are set later on the person's profile.

const INITIAL: UserActionResult = { ok: false, message: "" };

// `guided` draws the fields as numbered step cards, for the Add a
// person drawer (Brand v2, Jason 2026-12-30). The Admin page keeps the
// compact grid.
export function InviteForm({ companyId, guided = false }: { companyId: string; guided?: boolean }) {
  const [state, formAction, pending] = useActionState<
    UserActionResult,
    FormData
  >(createUserAction, INITIAL);

  const errorMessage =
    state && "ok" in state && !state.ok && state.message ? state.message : null;
  const warningMessage =
    state && "ok" in state && state.ok && state.warning ? state.warning : null;
  const { formRef, confirmationVisible } = useStayOpenForm(
    state,
    pending,
    (s) => Boolean(s && "ok" in s && s.ok)
  );

  const form = guided ? guidedStyles.steps : styles.form;
  const field = guided ? guidedStyles.step : styles.field;
  const label = guided ? guidedStyles.stepLabel : styles.label;
  const hint = (text: string) => (guided ? <p className={guidedStyles.stepHint}>{text}</p> : null);

  return (
    <form action={formAction} className={form} ref={formRef}>
      <input type="hidden" name="company_id" value={companyId} />

      <div className={field}>
        <label htmlFor="user-name" className={label}>
          Full name
        </label>
        {hint("What they are called on the team.")}
        <input
          id="user-name"
          name="full_name"
          required
          className={styles.input}
          disabled={pending}
        />
      </div>

      <div className={field}>
        <label htmlFor="user-email" className={label}>
          Email
        </label>
        {hint("Their invitation goes here.")}
        <input
          id="user-email"
          name="email"
          type="email"
          required
          className={styles.input}
          disabled={pending}
        />
      </div>

      <div className={field}>
        <label htmlFor="user-position" className={label}>
          Position
        </label>
        {hint("Their job title, if you want it shown.")}
        <input
          id="user-position"
          name="position"
          className={styles.input}
          placeholder="Job title (optional)"
          disabled={pending}
        />
      </div>

      <div className={field}>
        <label htmlFor="user-role" className={label}>
          Role
        </label>
        {hint("What they can do in the app.")}
        <select
          id="user-role"
          name="role"
          defaultValue="team_member"
          className={styles.select}
          disabled={pending}
        >
          <option value="team_member">Member</option>
          <option value="facilitator">Facilitator</option>
          <option value="company_admin">Company Admin</option>
        </select>
      </div>

      <label className={`${styles.checkOption} ${styles.formFull}`}>
        <input type="checkbox" name="send_invite_now" disabled={pending} />
        Send invite email now
      </label>

      {errorMessage ? (
        <p role="alert" className={styles.errorMessage}>
          {errorMessage}
        </p>
      ) : null}

      {warningMessage ? (
        <p role="status" className={styles.warningMessage}>
          {warningMessage} Use the Resend invite button on their row to try
          again.
        </p>
      ) : null}

      <div className={styles.submitRow}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pending}
        >
          {pending ? "Adding…" : "Add user"}
        </button>
        <ConfirmationChip visible={confirmationVisible} label="User added" />
      </div>
    </form>
  );
}
