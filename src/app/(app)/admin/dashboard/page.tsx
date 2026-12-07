import { requireRole } from "@/lib/auth/current-user";
import {
  getPlatformPulse,
  getCompanyActivity,
  computeAtRisk,
  getPracticeAdoption,
  getModelCostSummary,
  getSignupStats,
  getLatestThemes,
} from "@/lib/admin/dashboard-service";
import { readAnthropicCostSummary } from "@/lib/admin/anthropic-cost";
import { listSystemAdmins, listPortfolioAdmins } from "@/lib/admin/system-admins";
import {
  defaultInsightsFilters,
  getCoachingInsightsAdoption,
  getCoachingInsightsSynthesis,
  listCoachingInsightsCompanies,
} from "@/lib/admin/coaching-insights-service";
import { PageShell } from "@/components/ui/PageShell";
import { PulseNumber } from "./PulseNumber";
import { ActivityTable } from "./ActivityTable";
import { SystemAdminForm } from "./SystemAdminForm";
import { SystemAdminList } from "./SystemAdminList";
import { CoachingInsightsCard } from "./CoachingInsightsCard";
import { Sparkline } from "./Sparkline";
import { InfoTip } from "./InfoTip";
import styles from "./dashboard.module.css";
import { ScopeIntoCompanyButton } from "../companies/ScopeIntoCompanyButton";
import { BrandSwitch } from "./BrandSwitch";
import { getInstanceBrand } from "@/lib/brand/instance-brand";

export const metadata = { title: "Platform" };

// System-admin cross-company dashboard. Every module is fetched
// in parallel; each renders within its own card and does not
// depend on any other. Cards fade in with staggered animation
// (see dashboard.module.css .cardStagger*), so the page feels
// alive on load rather than dropping in as a single frame.

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  // Gate: only system_admin. Non-admins get redirected to /.
  // The session is kept now: the system admin list needs to know who
  // the viewer is so it never offers them a Delete on themselves.
  const session = await requireRole(["system_admin"]);

  const insightsInitialFilters = defaultInsightsFilters();
  const [
    pulse,
    activity,
    practices,
    costs,
    signups,
    themes,
    realCosts,
    insightsCompanies,
    insightsAdoption,
    insightsSynthesis,
    systemAdmins,
    portfolioAdmins,
    brand,
  ] = await Promise.all([
    getPlatformPulse(),
    getCompanyActivity(),
    getPracticeAdoption(),
    getModelCostSummary(),
    getSignupStats(),
    getLatestThemes(),
    readAnthropicCostSummary(),
    listCoachingInsightsCompanies(insightsInitialFilters),
    getCoachingInsightsAdoption(insightsInitialFilters),
    getCoachingInsightsSynthesis(insightsInitialFilters),
    listSystemAdmins(),
    listPortfolioAdmins(),
    getInstanceBrand(),
  ]);
  const atRisk = computeAtRisk(activity);
  // Prefer real invoiced numbers from the Anthropic Admin API when
  // the workspace is configured and at least one bucket has been
  // pulled; fall back to the local estimator otherwise. Per-company
  // mini-bars always use the local estimator (Anthropic doesn't
  // segment cost by our companies).
  const useRealCosts =
    realCosts.configured && realCosts.latestBucketDate !== null;
  const displayedCosts = useRealCosts
    ? {
        totalCents7d: realCosts.totalCents7d,
        totalCents30d: realCosts.totalCents30d,
        byDay: realCosts.byDay,
      }
    : {
        totalCents7d: costs.totalCents7d,
        totalCents30d: costs.totalCents30d,
        byDay: costs.byDay,
      };

  const maxCompanyConvos = Math.max(
    1,
    ...activity.map((r) => r.conversations30d)
  );
  const maxThemeCount = Math.max(1, ...themes.themes.map((t) => t.count));

  return (
    <PageShell
      eyebrow="System admin"
      title="Platform"
      subtitle="Cross-company view of what's live, what's active, and what needs attention. Numbers update on page load."
    >
      {/* ---- Pulse strip: 4 big platform numbers at the top ---- */}
      <section
        className={`${styles.pulseGrid} ${styles.cardStagger1}`}
        aria-label="Platform pulse"
      >
        <div className={styles.pulseCard}>
          <PulseNumber value={pulse.activeUsers7d} />
          <span className={`${styles.pulseLabel} ${styles.tipLabel}`}>
            Active users · 7d
            <InfoTip text="Distinct users who sent at least one message to the coach (Ask Aimee, About mode, or a Practice) in the last 7 days." />
          </span>
          <span className={styles.pulseCaption}>
            {pulse.activeUsers30d} in the last 30
          </span>
        </div>
        <div className={styles.pulseCard}>
          <PulseNumber value={pulse.turns7d} />
          <span className={`${styles.pulseLabel} ${styles.tipLabel}`}>
            Coaching turns · 7d
            <InfoTip text="One exchange = one turn (user message + coach response). A single conversation with 20 back-and-forths counts as 20 turns." />
          </span>
          <span className={styles.pulseCaption}>
            {pulse.turns30d.toLocaleString()} in 30d
          </span>
        </div>
        <div className={styles.pulseCard}>
          <PulseNumber value={pulse.newCompanies7d} />
          <span className={`${styles.pulseLabel} ${styles.tipLabel}`}>
            New companies · 7d
            <InfoTip text="Companies whose account was created in the last 7 days." />
          </span>
          <span className={styles.pulseCaption}>
            {signups.newUsers7d} new users, {signups.pendingInvites} invites
            pending
          </span>
        </div>
        <div className={styles.pulseCard}>
          <PulseNumber
            value={displayedCosts.totalCents7d}
            format="cents"
          />
          <span className={`${styles.pulseLabel} ${styles.tipLabel}`}>
            Token spend · 7d
            <InfoTip
              text={
                useRealCosts
                  ? "Real invoiced spend from Anthropic's Admin API, scoped to the AiMHigher workspace. Covers every model call the platform makes — coach turns, title generation, meeting analyzer, RD generator, strengths narrative, dashboard brief, themes clustering. Updated nightly at 05:00 UTC."
                  : "Estimated cost from the local token log. Covers every subsystem that makes a model call — coach turns and titles, meeting analyzer, RD generator, strengths narrative + results + team insights, dashboard brief, themes clustering, commitment clarity, measure critique + target check, facilitation review. Configure ANTHROPIC_ADMIN_KEY and ANTHROPIC_WORKSPACE_ID for real invoiced totals."
              }
            />
          </span>
          <span className={styles.pulseCaption}>
            ${(displayedCosts.totalCents30d / 100).toFixed(2)} in 30d
          </span>
        </div>
      </section>

      {/* ---- At-risk alert (only shown when there's something) ---- */}
      {atRisk.length > 0 ? (
        <section
          className={`${styles.atRiskCard} ${styles.cardStagger2}`}
          aria-label="Companies needing attention"
        >
          <div className={styles.atRiskHeader}>
            <span className={styles.atRiskDot} aria-hidden="true" />
            <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
              Needs attention
              <InfoTip text="Companies flagged for one of three coach-chat signals: nobody has held a coach conversation in 14+ days, coach conversations dropped from 4+ (last 30 days) to zero this week, or Follow-Through Rate is under 40% over the last 30 days. Meeting-transcript ingest is a separate pipeline and does NOT count as coach activity here. Click any row to jump into that company." />
            </h2>
            <span className={styles.atRiskCount}>{atRisk.length}</span>
          </div>
          <ul className={styles.atRiskList}>
            {atRisk.map((c) => (
              <li key={c.companyId} className={styles.atRiskRow}>
                <ScopeIntoCompanyButton
                  companyId={c.companyId}
                  className={styles.atRiskLink}
                >
                  <span className={styles.atRiskName}>{c.companyName}</span>
                  <span className={styles.atRiskReason}>{c.reason}</span>
                </ScopeIntoCompanyButton>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ---- Two-column: themes + conversations per company ---- */}
      <div className={styles.twoCol}>
        <section
          className={`${styles.card} ${styles.cardStagger3}`}
          aria-label="Top coaching themes"
        >
          <header className={styles.cardHeader}>
            <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
              Top coaching themes
              <InfoTip text="Nightly clustering job (runs at 06:00 UTC) samples the most recent conversation titles and openings across the platform, and asks Haiku to bucket them into the 5 most common themes." />
            </h2>
            <span className={styles.cardMeta}>
              {themes.refreshedAt
                ? `${themes.sourceCount} conversations · updated ${relativeDay(themes.refreshedAt)}`
                : "First clustering runs at 06:00 UTC"}
            </span>
          </header>
          {themes.themes.length === 0 ? (
            <p className={styles.emptyNote}>
              No themes snapshot yet. The nightly job at 06:00 UTC will
              cluster the most recent conversations and this card will
              populate on the next page load.
            </p>
          ) : (
            <ol className={styles.themeList}>
              {themes.themes.map((t, i) => (
                <li key={t.label} className={styles.themeItem}>
                  <div className={styles.themeHead}>
                    <span className={styles.themeRank}>{i + 1}</span>
                    <span className={styles.themeLabel}>{t.label}</span>
                    <span className={styles.themeCount}>{t.count}</span>
                  </div>
                  <div
                    className={styles.themeBarTrack}
                    aria-hidden="true"
                  >
                    <div
                      className={styles.themeBarFill}
                      style={{
                        width: `${(t.count / maxThemeCount) * 100}%`,
                      }}
                    />
                  </div>
                  <p className={styles.themeDescription}>{t.description}</p>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section
          className={`${styles.card} ${styles.cardStagger4}`}
          aria-label="Conversations per company"
        >
          <header className={styles.cardHeader}>
            <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
              Conversations per company
              <InfoTip text="Distinct coaching threads started in the last 30 days, per company. A single thread with many turns still counts as one conversation." />
            </h2>
            <span className={styles.cardMeta}>Last 30 days</span>
          </header>
          {activity.length === 0 ? (
            <p className={styles.emptyNote}>No conversations yet.</p>
          ) : (
            <ol className={styles.companyBarList}>
              {activity
                .filter((r) => r.conversations30d > 0)
                .slice(0, 8)
                .map((r) => (
                  <li key={r.companyId} className={styles.companyBarRow}>
                    <ScopeIntoCompanyButton
                      companyId={r.companyId}
                      className={styles.companyBarName}
                    >
                      {r.companyName}
                    </ScopeIntoCompanyButton>
                    <div
                      className={styles.companyBarTrack}
                      aria-hidden="true"
                    >
                      <div
                        className={styles.companyBarFill}
                        style={{
                          width: `${(r.conversations30d / maxCompanyConvos) * 100}%`,
                        }}
                      />
                    </div>
                    <span className={styles.companyBarValue}>
                      {r.conversations30d}
                    </span>
                  </li>
                ))}
            </ol>
          )}
        </section>
      </div>

      {/* ---- Practice adoption ---- */}
      <section
        className={`${styles.card} ${styles.cardStagger5}`}
        aria-label="Practice adoption"
      >
        <header className={styles.cardHeader}>
          <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
            Practice adoption
            <InfoTip text="How the guided practices are being used across the platform in the last 30 days. Hover the sub-labels for each column's definition." />
          </h2>
          <span className={styles.cardMeta}>Last 30 days</span>
        </header>
        <div className={styles.practiceGrid}>
          {practices.map((p) => (
            <div key={p.practiceId} className={styles.practiceTile}>
              <span className={styles.practiceName}>{p.title}</span>
              <div className={styles.practiceStats}>
                <div className={styles.practiceStat}>
                  <span className={styles.practiceStatValue}>
                    {p.started30d}
                  </span>
                  <span
                    className={`${styles.practiceStatLabel} ${styles.tipLabel}`}
                  >
                    started
                    <InfoTip text="Practice conversations created in the last 30 days, whether or not the person went past the opening chip." />
                  </span>
                </div>
                <div className={styles.practiceStat}>
                  <span className={styles.practiceStatValue}>
                    {p.multiTurn30d}
                  </span>
                  <span
                    className={`${styles.practiceStatLabel} ${styles.tipLabel}`}
                  >
                    engaged
                    <InfoTip text="Practice conversations with 3+ messages — proxy for 'the person actually engaged past the opener.'" />
                  </span>
                </div>
                <div className={styles.practiceStat}>
                  <span className={styles.practiceStatValue}>
                    {p.companies30d}
                  </span>
                  <span
                    className={`${styles.practiceStatLabel} ${styles.tipLabel}`}
                  >
                    companies
                    <InfoTip text="Distinct companies whose users started this practice at least once in the last 30 days." />
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ---- Token spend ---- */}
      <section
        className={`${styles.card} ${styles.cardStagger6}`}
        aria-label="Token spend"
      >
        <header className={styles.cardHeader}>
          <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
            Token spend
            <InfoTip
              text={
                useRealCosts
                  ? "Totals and daily chart pull real invoiced spend from Anthropic's Admin API, scoped to the AiMHigher workspace. Every model call the platform makes is included — coach, meeting analyzer, RD generator, strengths narrative, dashboard brief, themes clustering. Not attributable per company: Anthropic doesn't segment cost by our companies."
                  : "Sums the local coach_token_usage table. Every subsystem that makes a model call now logs here — coach turns and titles, meeting analyzer, RD generator, strengths narrative + results + team insights, dashboard brief, themes clustering, commitment clarity, measure critique + target check, facilitation review. Numbers are estimated from local rates; set ANTHROPIC_ADMIN_KEY + ANTHROPIC_WORKSPACE_ID for real invoiced totals."
              }
            />
          </h2>
          <span className={styles.cardMeta}>
            {useRealCosts
              ? "Real · all model calls · daily · last 30 days"
              : "Estimated · all model calls · daily · last 30 days"}
          </span>
        </header>
        <div className={styles.costLayout}>
          <div className={styles.costTotals}>
            <div>
              <span className={styles.costTotalLabel}>Last 7 days</span>
              <span className={styles.costTotalValue}>
                ${(displayedCosts.totalCents7d / 100).toFixed(2)}
              </span>
            </div>
            <div>
              <span className={styles.costTotalLabel}>Last 30 days</span>
              <span className={styles.costTotalValue}>
                ${(displayedCosts.totalCents30d / 100).toFixed(2)}
              </span>
            </div>
            <div>
              <span className={`${styles.costTotalLabel} ${styles.tipLabel}`}>
                Per Aimee conversation
                <InfoTip text="Average estimated cost of one plain Aimee conversation over the last 30 days, from the token log: every turn and title it cost. Started in the panel, and on the Aimee page. Agent conversations are not included." />
              </span>
              <span className={styles.costTotalValue}>
                {formatConversationCost(costs.perConversation.panel)} panel
              </span>
              <span className={styles.costTotalValue}>
                {formatConversationCost(costs.perConversation.page)} page
              </span>
            </div>
          </div>
          <div className={styles.costSparkWrap}>
            <Sparkline
              points={displayedCosts.byDay.map((d) => d.cents)}
              ariaLabel="Daily token spend over the last 30 days"
            />
          </div>
        </div>
      </section>

      {/* ---- Full company activity table ---- */}
      <section
        className={`${styles.card} ${styles.cardStagger7}`}
        aria-label="Company activity"
      >
        <header className={styles.cardHeader}>
          <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
            Company activity
            <InfoTip text="One row per company. Users = distinct people who sent a coach message in the window. Conv. = coaching threads started. Practices = practice conversations started (30d). Follow-through = kept on time ÷ (kept on time + kept late + missed + open past due), over the four weeks ending this Friday, the same figure as Coach HQ and the company Dashboard. Model cost is not shown per company because Anthropic doesn't segment API spend by our companies — see the platform total in the Token spend card above." />
          </h2>
          <span className={styles.cardMeta}>
            Click a header to sort. Click a company to open it.
          </span>
        </header>
        <ActivityTable rows={activity} />
      </section>

      {/* ---- Coaching insights (filterable) ----
          Sits at the bottom because it's the deepest surface —
          filters + adoption band + agent breakdown, with Passes
          2/3 layering themes + friction + product opportunities. */}
      <CoachingInsightsCard
        companies={insightsCompanies}
        initialFilters={insightsInitialFilters}
        initialAdoption={insightsAdoption}
        initialSynthesis={insightsSynthesis}
      />

      {/* ---- Branding: the temporary SOAR demo switch (0339) ---- */}
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Branding</h2>
        </div>
        <BrandSwitch initial={brand} />
      </section>

      {/* ---- System admins ----
          Here rather than on a company page because a system_admin
          belongs to no company. The page is already system_admin-only
          (requireRole above), so the surface that mints the role is
          reachable by exactly the people who hold it. */}
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
            System admins
            <InfoTip text="System admins see every company on this instance and belong to none, which is why they appear here rather than on any company's Team page. They receive the same invitation as any other user and set their own password. Company admins are invited from that company's Team page instead, with Add a person." />
          </h2>
        </div>
        <SystemAdminList
          admins={systemAdmins}
          currentProfileId={session.profile.id}
        />
        <SystemAdminForm />
      </section>

      {/* Portfolio admins. Its own card rather than a role option on
          the one above: the two roles are not variants of each other.
          A system_admin runs the platform; a portfolio_admin runs the
          portfolio of companies ON it, with instance-wide read and a
          closed list of three administrative writes (migrations
          0190-0192). Minting one is system_admin-only, which is what
          stops a portfolio_admin making another. */}
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={`${styles.cardTitle} ${styles.tipLabel}`}>
            Portfolio admins
            <InfoTip text="Portfolio admins read every company on this instance and belong to none. They can create companies, set company settings and features, archive a company, and invite people into company roles. They cannot change anything a company produces, cannot delete a company, and cannot create another portfolio admin or a system admin. Every scope-in and every administrative action is recorded." />
          </h2>
        </div>
        <SystemAdminList
          admins={portfolioAdmins}
          currentProfileId={session.profile.id}
          variant="portfolio_admin"
        />
        <SystemAdminForm variant="portfolio_admin" />
      </section>
    </PageShell>
  );
}

function relativeDay(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const h = Math.floor(ms / (60 * 60 * 1000));
  if (h < 24) return h <= 1 ? "just now" : `${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

// "4.2¢ (12)": the average, and how many conversations it is over, so
// an average of one is read as one. A dash when there were none.
function formatConversationCost(c: { conversations: number; avgCents: number }): string {
  if (c.conversations === 0) return "–";
  const avg = c.avgCents >= 100 ? `$${(c.avgCents / 100).toFixed(2)}` : `${c.avgCents.toFixed(1)}¢`;
  return `${avg} (${c.conversations})`;
}
