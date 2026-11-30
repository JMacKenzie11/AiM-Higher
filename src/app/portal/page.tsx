import { getPortal, getPortalProposals } from "@/lib/diagnostics/service";
import { PortalDashboard, type PortalLinks } from "./PortalDashboard";
import styles from "./portal.module.css";

// A CLIENT'S DASHBOARD (0307; since 0334 the time saved: Jason,
// 2026-11-30). Read as the person: portal_client() and
// portal_dashboard() return their own client's rows and never a
// failure's reason. A proposal waiting for the owner's signature (0312)
// comes first, so it is the first thing they see after signing in.

const LINKS: PortalLinks = {
  proposal: (id) => `/portal/proposals/${id}`,
  proposalPdf: (id) => `/portal/proposals/${id}/pdf`,
};

export default async function PortalPage() {
  const [view, proposals] = await Promise.all([getPortal(), getPortalProposals()]);
  if (!view) {
    return (
      <main className={styles.main}>
        <section className={styles.card}>
          <h1 className={styles.cardTitle}>Nothing to show yet</h1>
          <p className={styles.muted}>Your dashboard isn&rsquo;t set up yet. We&rsquo;ll let you know when it is.</p>
        </section>
      </main>
    );
  }
  return <PortalDashboard view={view} proposals={proposals} links={LINKS} />;
}
