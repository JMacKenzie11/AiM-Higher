import { requireDiagnostics } from "@/lib/diagnostics/access";
import { listHoursBackLeads, type HoursBackLead } from "@/lib/diagnostics/service";
import { WEEKS_A_YEAR, dollars, oneDecimal } from "@/lib/hours-back/scorecard";
import { PageShell } from "@/components/ui/PageShell";
import { SectionNav } from "../SectionNav";
import styles from "../diagnostics.module.css";

export const metadata = { title: "Leads" };

// HOURS BACK LEADS (0337): everyone who started the public scorecard at
// /hours, newest first, with their hours, what that costs them, their
// three biggest tasks and how far they got. A lead is not a client:
// a client is still added by hand once you have spoken to them.

function when(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Toronto" });
}

function stage(l: HoursBackLead): string {
  if (l.booking_clicked_at) return "Clicked to book";
  if (l.plan_seen_at) return "Saw their plan";
  return "Started";
}

export default async function LeadsPage() {
  await requireDiagnostics();
  const leads = await listHoursBackLeads();
  const week = Date.now() - 7 * 24 * 3600_000;
  const thisWeek = leads.filter((l) => Date.parse(l.created_at) >= week).length;
  const sawPlan = leads.filter((l) => l.plan_seen_at).length;
  const booked = leads.filter((l) => l.booking_clicked_at).length;

  return (
    <PageShell eyebrow="Hours Back" title="Leads" subtitle="Everyone who started the Where does my week go? scorecard, newest first." flush>
      <SectionNav current="leads" />
      <section className={styles.figures} aria-label="Totals">
        <Figure value={String(leads.length)} label="Leads" />
        <Figure value={String(thisWeek)} label="In the last 7 days" />
        <Figure value={String(sawPlan)} label="Saw their plan" />
        <Figure value={String(booked)} label="Clicked to book" tone={booked > 0 ? "good" : undefined} />
      </section>

      <section className={styles.card} aria-labelledby="dx-leads">
        <div className={styles.cardHeader}>
          <h2 id="dx-leads" className={styles.cardTitle}>
            Newest first
          </h2>
          <span className={styles.cardMeta}>{leads.length}</span>
        </div>
        {leads.length === 0 ? (
          <p className={styles.empty}>No leads yet. They appear here when someone starts the scorecard at /hours.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Lead</th>
                  <th>Started</th>
                  <th className={styles.num}>Hours a week</th>
                  <th className={styles.num}>A year</th>
                  <th>Three biggest tasks</th>
                  <th>How far</th>
                  <th>Kit</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.first_name}
                      <div className={styles.muted}>{l.email}</div>
                    </td>
                    <td>
                      {when(l.created_at)}
                      <div className={styles.muted}>{l.arrived_via === "kit" ? "From a Kit email" : "From a link"}</div>
                    </td>
                    <td className={styles.num}>{oneDecimal(l.hours_a_week)}</td>
                    <td className={styles.num}>{l.hourly_value ? dollars(l.hours_a_week * l.hourly_value * WEEKS_A_YEAR) : ""}</td>
                    <td className={styles.muted}>{l.top_tasks.join("; ")}</td>
                    <td>
                      {stage(l)}
                      <div className={styles.muted}>{when(l.booking_clicked_at ?? l.plan_seen_at)}</div>
                    </td>
                    <td className={styles.muted}>{l.kit_synced_at ? "Sent" : "Not sent"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </PageShell>
  );
}

function Figure({ value, label, tone }: { value: string; label: string; tone?: "good" | "bad" }) {
  return (
    <div className={styles.figure}>
      <span className={`${styles.figureValue} ${tone === "good" ? styles.figureGood : ""}`}>{value}</span>
      <span className={styles.figureLabel}>{label}</span>
    </div>
  );
}
