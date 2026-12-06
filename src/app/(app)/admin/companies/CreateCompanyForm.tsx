"use client";

import { useActionState } from "react";
import {
  createCompanyAction,
  type CompanyResult,
} from "@/lib/companies/actions";
import { COMPANY_FEATURES } from "@/lib/companies/features";
import styles from "./admin.module.css";
import { COMPANY_TIMEZONES } from "@/lib/companies/timezones";

const INITIAL: CompanyResult = { ok: false, message: "" };

export function CreateCompanyForm() {
  const [state, formAction, pending] = useActionState<
    CompanyResult,
    FormData
  >(createCompanyAction, INITIAL);

  const errorMessage =
    state && "ok" in state && !state.ok && state.message ? state.message : null;
  const succeeded = state && "ok" in state && state.ok && !pending;

  return (
    <form action={formAction} className={styles.form}>
      <div className={styles.field}>
        <label htmlFor="company-name" className={styles.label}>
          Company name
        </label>
        <input
          id="company-name"
          name="name"
          required
          className={styles.input}
          disabled={pending}
        />
      </div>

      <div className={styles.field}>
        <label htmlFor="company-industry" className={styles.label}>
          Industry
        </label>
        <input
          id="company-industry"
          name="industry"
          className={styles.input}
          placeholder="e.g. Construction, SaaS, Healthcare"
          disabled={pending}
        />
      </div>

      <div className={styles.field}>
        <label htmlFor="company-timezone" className={styles.label}>
          Timezone
        </label>
        <select
          id="company-timezone"
          name="timezone"
          defaultValue="America/Anchorage"
          className={styles.select}
          disabled={pending}
        >
          {COMPANY_TIMEZONES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      <div className={`${styles.field} ${styles.formFull}`}>
        <span className={styles.label}>Features</span>
        <ul className={styles.featureList}>
          {COMPANY_FEATURES.filter((f) => !f.hidden).map((f) => (
            <li key={f.value} className={styles.featureItem}>
              <label className={styles.featureRow}>
                <input
                  type="checkbox"
                  className={styles.featureCheckbox}
                  name="features"
                  value={f.value}
                  defaultChecked={f.defaultOnCreate ?? false}
                  disabled={pending}
                />
                <span className={styles.featureText}>
                  <span className={styles.featureName}>{f.label}</span>
                  <span className={styles.featureHint}>{f.hint}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <p className={styles.fieldHint}>
          Controls which modules appear in the nav. Every company has the Execution Platform.
        </p>
      </div>

      {errorMessage ? (
        <p role="alert" className={styles.errorMessage}>
          {errorMessage}
        </p>
      ) : null}
      {succeeded ? (
        <p role="status" className={styles.successMessage}>
          Company created.
        </p>
      ) : null}

      <div className={styles.submitRow}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pending}
        >
          {pending ? "Creating…" : "Create company"}
        </button>
      </div>
    </form>
  );
}
