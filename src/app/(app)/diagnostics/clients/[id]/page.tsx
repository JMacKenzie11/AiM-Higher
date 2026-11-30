import Link from "next/link";
import { notFound } from "next/navigation";
import { requireDiagnostics } from "@/lib/diagnostics/access";
import { getClient, listAutomationAccounts, listBots, listClientPeople, listClientTasks, listProposals } from "@/lib/diagnostics/service";
import { CLIENT_SOURCES } from "@/lib/diagnostics/types";
import { PageShell } from "@/components/ui/PageShell";
import { ClientButton } from "../../ClientDrawer";
import { ArchiveButton, StartDiagnosticButton } from "../../ActionButtons";
import { shortDate } from "../../format";
import { DecisionChip, StatusChip } from "../../Chips";
import { AutomationTasks } from "./AutomationTasks";
import { ClientBots } from "./ClientBots";
import { People } from "./People";
import { AutomationAccounts } from "../../AutomationAccounts";
import { Proposals } from "./Proposals";
import styles from "../../diagnostics.module.css";

export const metadata = { title: "Diagnostic client" };

type PageProps = { params: Promise<{ id: string }> };

// One client: their details, the tasks being automated for them and the
// bots doing them (0334), the people who sign in to see them (0307),
// their proposals (0312), and every diagnostic run for them.
export default async function DiagnosticClientPage({ params }: PageProps) {
  await requireDiagnostics();
  const { id } = await params;
  const [found, people, bots, tasks, proposals, accounts] = await Promise.all([
    getClient(id),
    listClientPeople(id),
    listBots(id),
    listClientTasks(id),
    listProposals(id),
    listAutomationAccounts(id),
  ]);
  if (!found) notFound();
  const { client, diagnostics } = found;
  const ownerEmail = client.owner_email?.trim().toLowerCase() || null;
  const ownerHasLogin = Boolean(ownerEmail && people.some((p) => p.email?.toLowerCase() === ownerEmail));
  const source = CLIENT_SOURCES.find((s) => s.value === client.source)?.label;
  const details: Array<[string, string | null]> = [
    ["Owner", [client.owner_name, client.owner_email].filter(Boolean).join(", ") || null],
    ["Industry", client.industry],
    ["Employees", client.employee_count != null ? String(client.employee_count) : null],
    ["Where", [client.city, client.country].filter(Boolean).join(", ") || null],
    ["How they came", source ?? null],
    ["Notes", client.notes],
  ];

  return (
    <PageShell
      eyebrow={client.archived_at ? "Capacity Diagnostic client, archived" : "Capacity Diagnostic client"}
      title={client.name}
      backHref="/diagnostics/clients"
      backLabel="Clients"
    >
      <section className={styles.card} aria-labelledby="client-details">
        <div className={styles.cardHeader}>
          <h2 id="client-details" className={styles.cardTitle}>
            Details
          </h2>
          <span className={styles.headerAction}>
            <span className={styles.formRow}>
              {/* Their portal as they see it, read only (0313). */}
              <Link href={`/portal-preview/${client.id}`} className={`${styles.secondary} ${styles.small}`}>
                See their portal
              </Link>
              <ClientButton client={client} label="Edit" />
              <ArchiveButton kind="client" id={client.id} archived={Boolean(client.archived_at)} />
            </span>
          </span>
        </div>
        <ul className={styles.plainList}>
          {details.map(([label, value]) => (
            <li key={label}>
              <span className={styles.muted}>{label}</span>
              <span>{value ?? "Not set"}</span>
            </li>
          ))}
        </ul>
      </section>

      <AutomationTasks clientId={client.id} tasks={tasks} bots={bots} archived={Boolean(client.archived_at)} />

      <ClientBots clientId={client.id} clientName={client.name} country={client.country} bots={bots} tasks={tasks} archived={Boolean(client.archived_at)} />

      <People clientId={client.id} people={people} archived={Boolean(client.archived_at)} />

      <AutomationAccounts clientId={client.id} accounts={accounts} archived={Boolean(client.archived_at)} />

      <Proposals
        clientId={client.id}
        proposals={proposals}
        ownerEmail={ownerEmail}
        ownerHasLogin={ownerHasLogin}
        archived={Boolean(client.archived_at)}
      />

      <section className={styles.card} aria-labelledby="client-dx">
        <div className={styles.cardHeader}>
          <h2 id="client-dx" className={styles.cardTitle}>
            Diagnostics
          </h2>
          <span className={styles.cardMeta}>{diagnostics.length}</span>
          {client.archived_at ? null : (
            <span className={styles.headerAction}>
              <StartDiagnosticButton clientId={client.id} />
            </span>
          )}
        </div>
        {diagnostics.length === 0 ? (
          <p className={styles.empty}>None yet.</p>
        ) : (
          <ul className={styles.plainList}>
            {diagnostics.map((d) => (
              <li key={d.id}>
                <Link href={`/diagnostics/${d.id}`} className={styles.link}>
                  Started {shortDate(d.created_at)}
                </Link>
                <span className={styles.formRow}>
                  <StatusChip status={d.status} />
                  <DecisionChip decision={d.decision} />
                  {d.archived_at ? <span className={`${styles.chip} ${styles.chipMuted}`}>Archived</span> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PageShell>
  );
}
