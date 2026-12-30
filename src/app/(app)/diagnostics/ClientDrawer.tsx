"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Drawer } from "@/components/ui/Drawer";
import { saveClientAction, type ClientInput } from "@/lib/diagnostics/actions";
import { CLIENT_SOURCES, type ClientRow } from "@/lib/diagnostics/types";
import { useDxAction } from "./useDxAction";
import admin from "../admin/companies/admin.module.css";
import guided from "@/components/ui/guided.module.css";
import styles from "./diagnostics.module.css";

// Add a client, or edit one: the diagnostic_clients fields in the
// house drawer. Unmounts on close, so every open seeds from props.

function seed(c: ClientRow | null): ClientInput {
  return {
    name: c?.name ?? "",
    owner_name: c?.owner_name ?? "",
    owner_email: c?.owner_email ?? "",
    industry: c?.industry ?? "",
    employee_count: c?.employee_count ?? "",
    city: c?.city ?? "",
    country: c?.country ?? "",
    source: c?.source ?? "",
    notes: c?.notes ?? "",
  };
}

export function ClientButton({ client, label }: { client: ClientRow | null; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`${styles.secondary} ${styles.small}`} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open ? <ClientDrawer client={client} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ClientDrawer({ client, onClose }: { client: ClientRow | null; onClose: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState<ClientInput>(() => seed(client));
  const { pending, error, run } = useDxAction();
  const set = (k: keyof ClientInput) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function save() {
    run(
      () => saveClientAction(client?.id ?? null, form),
      (r) => {
        onClose();
        if (!client && r.id) router.push(`/diagnostics/clients/${r.id}`);
      }
    );
  }

  const field = (k: keyof ClientInput, label: string, hint: string, props: Record<string, unknown> = {}) => (
    <div className={guided.step}>
      <label className={guided.stepLabel} htmlFor={`client-${k}`}>
        {label}
      </label>
      <p className={guided.stepHint}>{hint}</p>
      <input id={`client-${k}`} className={admin.input} value={String(form[k] ?? "")} onChange={set(k)} {...props} />
    </div>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      name="diagnostic-client"
      eyebrow={client ? "Edit client" : "Add a client"}
      title={client?.name ?? "New client"}
      footer={
        <>
          <button type="button" className={styles.primary} onClick={save} disabled={pending}>
            Save
          </button>
          <button type="button" className={styles.secondary} onClick={onClose} disabled={pending}>
            Cancel
          </button>
          {error ? <span className={styles.error} role="alert">{error}</span> : null}
        </>
      }
    >
      <div className={`${styles.body} ${guided.steps}`}>
        {field("name", "Business name", "What the client calls the business.", { maxLength: 200, autoFocus: true })}
        {field("owner_name", "Owner", "The person we deal with.", { maxLength: 200 })}
        {field("owner_email", "Owner email", "Where reports and invitations go.", { type: "email", maxLength: 320 })}
        {field("industry", "Industry", "What the business sells or does.", { maxLength: 200 })}
        {field("employee_count", "Employees", "A rough head count is fine.", { inputMode: "numeric" })}
        {field("city", "City", "Where the business is based.", { maxLength: 200 })}
        <div className={guided.step}>
          <label className={guided.stepLabel} htmlFor="client-country">
            Country
          </label>
          <p className={guided.stepHint}>Used for time zone and holidays.</p>
          <select id="client-country" className={admin.select} value={form.country} onChange={set("country")}>
            <option value="">Not set</option>
            <option value="CA">Canada</option>
            <option value="US">United States</option>
          </select>
        </div>
        <div className={guided.step}>
          <label className={guided.stepLabel} htmlFor="client-source">
            How they came
          </label>
          <p className={guided.stepHint}>Where the lead first heard of us.</p>
          <select id="client-source" className={admin.select} value={form.source} onChange={set("source")}>
            <option value="">Not set</option>
            {CLIENT_SOURCES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div className={guided.step}>
          <label className={guided.stepLabel} htmlFor="client-notes">
            Notes
          </label>
          <p className={guided.stepHint}>Anything worth remembering about them.</p>
          <textarea id="client-notes" className={styles.textarea} value={form.notes} onChange={set("notes")} maxLength={8000} />
        </div>
      </div>
    </Drawer>
  );
}
