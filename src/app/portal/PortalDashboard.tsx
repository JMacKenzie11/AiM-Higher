import Link from "next/link";
import type { PortalProposalListItem, PortalView } from "@/lib/diagnostics/service";
import { portalModel } from "@/lib/diagnostics/portal";
import { shortDate } from "../(app)/diagnostics/format";
import { BotHealth } from "./BotHealth";
import { SavingsDashboard } from "./SavingsDashboard";
import styles from "./portal.module.css";

// A CLIENT'S DASHBOARD, the page itself: the client's own (page.tsx)
// and a system admin's preview of it (0313, portal-preview/), from the
// one component so the preview cannot drift from what the client sees.
// Where the links go is the caller's: the client's own proposal pages,
// or the admin's. Since 0334 the body is the time saved
// (SavingsDashboard): the tasks being automated and what they save.
// Since 0352 the bots doing them, and how each is running (BotHealth).

export type PortalLinks = {
  proposal: (id: string) => string;
  proposalPdf: (id: string) => string;
};

export function PortalDashboard({ view, proposals, links }: { view: PortalView; proposals: PortalProposalListItem[]; links: PortalLinks }) {
  const now = new Date();
  const model = portalModel(view.tasks, view.bots, now);

  return (
    <>
      <div className={styles.hero}>
        <div className={styles.heroInner}>
          <h1 className={styles.title}>Your automations</h1>
          <p className={styles.eyebrow}>The hours your automations give back, counted every day they run.</p>
        </div>
      </div>
      <main className={styles.main}>
        {proposals
          .filter((p) => !p.client_signed_at)
          .map((p) => (
            <section key={p.id} className={`${styles.card} ${styles.readoutCard} ${styles.proposalCard}`} aria-labelledby={`proposal-${p.id}`}>
              <div>
                <p className={styles.proposalKick}>Ready for your signature</p>
                <h2 id={`proposal-${p.id}`} className={styles.cardTitle}>
                  {p.title}
                </h2>
                <p className={styles.muted}>Version {p.version}, sent {shortDate(p.published_at.slice(0, 10))}. Read it through, then sign it on the same page.</p>
              </div>
              <span className={styles.actions}>
                <Link href={links.proposal(p.id)} className={styles.primaryLink}>
                  Review and sign
                </Link>
              </span>
            </section>
          ))}

        <SavingsDashboard model={model} clientName={view.client.name} />

        <BotHealth bots={model.bots} now={now} />

        {proposals
          .filter((p) => p.client_signed_at)
          .map((p) => (
            <section key={p.id} className={`${styles.card} ${styles.readoutCard}`} aria-labelledby={`proposal-${p.id}`}>
              <div>
                <h2 id={`proposal-${p.id}`} className={styles.cardTitle}>
                  {p.title}
                </h2>
                <p className={styles.muted}>Signed {shortDate(p.client_signed_at!.slice(0, 10))}. Version {p.version}.</p>
              </div>
              <span className={styles.actions}>
                <Link href={links.proposal(p.id)} className={styles.secondaryLink}>
                  Read it here
                </Link>
                <a href={links.proposalPdf(p.id)} className={styles.primaryLink}>
                  Download the PDF
                </a>
              </span>
            </section>
          ))}

      </main>
    </>
  );
}
