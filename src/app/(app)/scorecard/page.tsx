import Link from "next/link";
import { SplitTile } from "@/components/ui/SplitTile";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { isAdminForCompany } from "@/lib/auth/permissions";
import {
  loadCompanyScorecard,
  trajectoryFor,
  overallTrajectory,
} from "@/lib/maturity/service";
import { DISCIPLINES } from "@/lib/maturity/disciplines";
import type { ChartFunctionIssue } from "@/lib/maturity/scorers/chart";
import { loadCompanySetupIfAdmin } from "@/lib/dashboard/setup-steps";
import { SetupChecklist } from "@/components/setup/SetupChecklist";
import { PageShell } from "@/components/ui/PageShell";
import { Sparkline } from "./Sparkline";
import { formatShortDate } from "@/lib/dates";
import styles from "./scorecard.module.css";
import { getCompanyBasics } from "@/lib/companies/basics";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { loadProcessStatus } from "@/lib/process/load";
import { ProcessMap } from "@/components/process/ProcessMap";
import { PlanAction } from "@/components/process/PlanAction";
import { latestWorkshopDesign } from "@/lib/workshop/service";
import { canUseSoarIn } from "@/lib/workshop/access";
import { IMPLEMENTATION_ROLES } from "@/components/sidebar/sections";
import { simplifyOn } from "@/lib/ui/simplify";

export const metadata = { title: "AiMS Implementation" };

// AiMS Scorecard — company-wide discipline maturity view.
//
// Visible to every signed-in member of the company (transparency by
// design — everyone sees the same view leaders do). The score is
// computed LIVE on every page load so a change in behavior shows up
// today, not next Monday when the cron runs; the historical
// timeseries lines come from company_discipline_snapshots.
//
// This route previously redirected to /chart (see git history for
// the /scorecard → /chart migration). Repurposing the URL for the
// AiMS Scorecard because the old redirect stub was the only thing
// living here — no live callers to break.

export const dynamic = "force-dynamic";

export default async function ScorecardPage() {
  const session = await requireProfile();
  // Coaches, system admins and portfolio admins (Jason, 2026-11-29: not
  // company admins for now). Everyone else goes to the Dashboard.
  if (!IMPLEMENTATION_ROLES.includes(session.profile.role)) redirect("/dashboard");
  const companyId = await getEffectiveCompanyId(session);
  if (!companyId) redirect("/admin/companies");

  // The scorecard, the company's name and the setup checklist,
  // together: each needs only the company.
  const canManageCompany = isAdminForCompany(session.profile, companyId);
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const [scorecard, companyRow, setup, process] = await Promise.all([
    loadCompanyScorecard(companyId),
    getCompanyBasics(companyId),
    loadCompanySetupIfAdmin(companyId, session, canManageCompany),
    loadProcessStatus(supabase, companyId),
  ]);
  // Step 3's way into SOAR-In, for the people who can design a workshop
  // (0332): continue the newest design, or start one.
  const soarIn = canUseSoarIn(session.profile, companyId);
  const workshop = soarIn ? await latestWorkshopDesign(supabase, companyId) : null;
  const overallTrend = overallTrajectory(scorecard);
  const companyName = companyRow?.name ?? "your company";

  // First-run setup checklist. Rendered as the top card for any
  // caller who can manage this company (sysadmin, company admin
  // scoped here, or assigned guide). The card stays visible even
  // after every step ticks off so admins have a permanent "here's
  // the map" reference on the implementation surface. Nothing about
  // completion is persisted — steps derive per render.

  return (
    <PageShell
      eyebrow="Home"
      title="AiMS Implementation"
      subtitle={
        // Shorter under the "short-intros" switch (change 10).
        simplifyOn("short-intros")
          ? `How consistently ${companyName} practices the AiMS disciplines.`
          : `An overview of how consistently the AiMS disciplines are being practiced across ${companyName}.`
      }
      ariaLabel="Scorecard summary"
      heroExtras={
        <div className={styles.overallRow}>
          <OverallDial score={scorecard.overall.score} />
          <div className={styles.overallMeta}>
            <p className={styles.overallLabel}>Overall</p>
            <TrendChip trajectory={overallTrend} />
            <p className={styles.overallCaption}>
              {scorecard.overall.disciplinesCounted} of {DISCIPLINES.length}{" "}
              disciplines counted · updated live
            </p>
          </div>
          <div className={styles.overallSpark}>
            <Sparkline
              points={scorecard.overallTimeseries.map((p) => ({
                x: p.date,
                y: p.score,
              }))}
              width={280}
              height={64}
              ariaLabel="Overall score over the last 26 weeks"
            />
            <p className={styles.overallSparkCaption}>Last 26 weeks</p>
          </div>
        </div>
      }
    >
      {/* The AiMS process, first (Jason, 2026-11-29). */}
      <ProcessMap
        companyName={companyName}
        status={process}
        planAction={soarIn ? <PlanAction design={workshop} /> : undefined}
        soarHref={workshop ? `/workshop/${workshop.id}` : null}
        canBuildChart={canManageCompany}
      />
      {setup ? (
          <SetupChecklist
            steps={setup.steps}
            companyName={setup.companyName}
          />
        ) : null}
        <div className={styles.grid}>
          {DISCIPLINES.map((config) => {
            const score = scorecard.disciplines.find(
              (d) => d.key === config.key
            );
            const trend = trajectoryFor(config.key, scorecard);
            const spark = scorecard.timeseries[config.key];
            return (
              // The Scoreboard split tile, stacked (2026-11-21): the
              // discipline and its score on navy, the read below.
              <SplitTile
                key={config.key}
                as="article"
                id={`discipline-${config.key}`}
                stacked
                className={styles.splitCard}
                bodyClassName={styles.splitBody}
                title={
                  <span className={styles.cardTitleGroup}>
                    {config.label}
                    <InfoTip note={config.scoringNote} label={config.label} />
                  </span>
                }
                aside={<ScorePill score={score?.score ?? null} />}
              >
                <p className={styles.cardBlurb}>{config.blurb}</p>

                {config.showsTrend ? (
                  <div className={styles.cardTrendRow}>
                    <TrendChip trajectory={trend} />
                    <div className={styles.cardSpark}>
                      <Sparkline
                        points={spark.map((p) => ({ x: p.date, y: p.score }))}
                        width={140}
                        height={36}
                        ariaLabel={`${config.label} score over the last 26 weeks`}
                      />
                    </div>
                  </div>
                ) : null}

                <Breakdown
                  discipline={config.key}
                  breakdown={score?.breakdown ?? {}}
                  scoreIsNull={score?.score === null || score?.score === undefined}
                />

                <Link href={config.href} className={styles.cardCta}>
                  {config.hrefLabel} →
                </Link>
              </SplitTile>
            );
          })}
        </div>

        <p className={styles.footer}>
          Snapshots taken every Monday. Live score as of{" "}
          {formatShortDate(scorecard.computedAt.slice(0, 10))}.
        </p>
    </PageShell>
  );
}

// -----------------------------------------------------------------
// Presentation bits — small enough to keep inline. Extract into
// their own files when they grow past one screen.
// -----------------------------------------------------------------

// Small "?" affordance in the card header. Uses the browser's native
// title tooltip so we don't have to build our own popover — cheap,
// works on hover + long-press, screen readers pick it up via aria-
// label. Not visually cute, but functional and zero-JS.
function InfoTip({ note, label }: { note: string; label: string }) {
  return (
    <button
      type="button"
      className={styles.infoTip}
      aria-label={`How ${label} is scored: ${note}`}
      title={note}
      tabIndex={0}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="16" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
    </button>
  );
}

function OverallDial({ score }: { score: number | null }) {
  if (score === null) {
    return (
      <div className={`${styles.overallDial} ${styles.overallDialMuted}`}>
        <span className={styles.overallDialNumber}>—</span>
      </div>
    );
  }
  return (
    <div className={styles.overallDial}>
      <span className={styles.overallDialNumber}>{score.toFixed(1)}</span>
      <span className={styles.overallDialOutOf}>/ 10</span>
    </div>
  );
}

function ScorePill({ score }: { score: number | null }) {
  if (score === null) {
    return <span className={`${styles.pill} ${styles.pillMuted}`}>Not enabled</span>;
  }
  // Colour band: 0–4 red-ish, 4–7 amber, 7–10 green. Uses existing
  // brand tokens so the palette stays coherent across pages.
  const band =
    score >= 7 ? styles.pillGood : score >= 4 ? styles.pillMid : styles.pillLow;
  return (
    <span className={`${styles.pill} ${band}`}>
      {score.toFixed(1)}
      <span className={styles.pillOutOf}>/10</span>
    </span>
  );
}

function TrendChip({
  trajectory,
}: {
  trajectory: { delta: number; priorDate: string } | null;
}) {
  if (!trajectory) {
    return <span className={styles.trendChip}>Not enough history yet</span>;
  }
  const delta = trajectory.delta;
  if (delta === 0) {
    return (
      <span className={`${styles.trendChip} ${styles.trendFlat}`}>
        → Flat vs {formatShortDate(trajectory.priorDate)}
      </span>
    );
  }
  const arrow = delta > 0 ? "↑" : "↓";
  const cls = delta > 0 ? styles.trendUp : styles.trendDown;
  return (
    <span className={`${styles.trendChip} ${cls}`}>
      {arrow} {delta > 0 ? "+" : ""}
      {delta.toFixed(1)} vs {formatShortDate(trajectory.priorDate)}
    </span>
  );
}

// Renders a small evidence list under each score. The shape of the
// breakdown differs per discipline; we keep the render server-side so
// no client hydration is needed for what's essentially static text.
function Breakdown({
  discipline,
  breakdown,
  scoreIsNull,
}: {
  discipline: string;
  breakdown: Record<string, unknown>;
  scoreIsNull: boolean;
}) {
  if (scoreIsNull) {
    return (
      <p className={styles.breakdownMuted}>
        This discipline turns on when the company enables the underlying
        feature.
      </p>
    );
  }

  const lines = evidenceLines(discipline, breakdown);
  return (
    <>
      {lines.length > 0 ? (
        <ul className={styles.breakdown}>
          {lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      ) : null}
      {discipline === "chart" ? (
        <ChartIssuesList
          issues={
            Array.isArray(breakdown.issues)
              ? (breakdown.issues as ChartFunctionIssue[])
              : []
          }
        />
      ) : null}
    </>
  );
}

// Chart-specific footnote: which functions are missing what. Complete
// functions are already filtered out server-side, so this list only
// surfaces things a user could act on. Trims to the first 5 to keep
// the card compact — "+N more" prompts the user to click through.
function ChartIssuesList({ issues }: { issues: ChartFunctionIssue[] }) {
  if (issues.length === 0) return null;
  const visible = issues.slice(0, 5);
  const remaining = issues.length - visible.length;
  const missingLabel = (m: ChartFunctionIssue["missing"][number]) =>
    m === "lead" ? "Lead" : "critical success factor";
  return (
    <details className={styles.issues}>
      <summary className={styles.issuesSummary}>
        {issues.length === 1
          ? "1 function needs attention"
          : `${issues.length} functions need attention`}
      </summary>
      <ul className={styles.issuesList}>
        {visible.map((fn) => (
          <li key={fn.id}>
            <span className={styles.issuesName}>{fn.name}</span>
            <span className={styles.issuesMissing}>
              Missing {fn.missing.map(missingLabel).join(", ")}
            </span>
          </li>
        ))}
      </ul>
      {remaining > 0 ? (
        <p className={styles.issuesMore}>+{remaining} more</p>
      ) : null}
    </details>
  );
}

// Discipline-specific evidence rendering. Kept alongside the page so
// adding a new discipline is a two-file change (scorer + evidence
// case). No unit tests — the strings are the UI copy.
function evidenceLines(
  discipline: string,
  b: Record<string, unknown>
): string[] {
  const n = (k: string) => (typeof b[k] === "number" ? (b[k] as number) : 0);
  const bool = (k: string) => b[k] === true;
  switch (discipline) {
    case "foundation":
      return [
        bool("purpose") ? "Purpose statement set" : "Purpose statement missing",
        bool("vision") ? "Vision set" : "Vision missing",
        `${n("values")} core values`,
        `${n("differentiators")} differentiators`,
      ];
    case "chart":
      return n("totalFunctions") === 0
        ? ["No functions on the chart yet"]
        : [
            `${n("totalFunctions")} functions`,
            `${n("withLead")} have a Lead assigned`,
            `${n("withMeasure")} have at least one critical success factor`,
          ];
    case "planning":
      if (!bool("openQuarter")) {
        return ["No open quarter — open one to begin scoring this discipline"];
      }
      if (!bool("cascadePopulated")) {
        return [
          `${n("sfas")} focus areas, ${n("goals")} goals, ${n("priorities")} priorities in the open quarter`,
          "Cascade not yet populated — add focus areas, goals, and quarterly priorities to begin scoring",
        ];
      }
      return [
        `${n("sfas")} focus areas, ${n("goals")} goals, ${n("priorities")} priorities in the open quarter`,
        n("goalsPastDue") === 0
          ? "No goals past their target date yet"
          : `${n("goalsClosed")} of ${n("goalsPastDue")} past-target goals complete (${n("goalClosureRate")}%)`,
        n("prioritiesPastDue") === 0
          ? "No priorities past their due date yet"
          : `${n("prioritiesClosed")} of ${n("prioritiesPastDue")} past-due priorities complete (${n("priorityClosureRate")}%)`,
      ];
    case "execution":
      return [
        `${n("followThroughPct")}% follow-through (kept ÷ resolved) over the last ${n("windowDays")} days`,
        `${n("openCount")} commitments open`,
        `${n("agingCount")} open more than 14 days past due`,
      ];
    case "measures":
      return n("totalMeasures") === 0
        ? ["No measures set up yet"]
        : [
            `${n("totalMeasures")} active measures`,
            `${n("targetPct")}% have a target set`,
            `${n("cadencePct")}% logged in the last 7 days`,
          ];
    case "meetings":
      return [
        `${n("meetingCount")} meetings in the last ${n("windowWeeks")} weeks (across ${n("weeksWithMeeting")} of ${n("windowWeeks")} weeks)`,
        n("reviewsCounted") > 0
          ? `Avg facilitation score ${n("meanQuality")}/10 across ${n("reviewsCounted")} reviewed meetings`
          : "No facilitation reviews recorded yet",
      ];
    case "solution_seeking":
      if (n("issuesSurfaced") === 0) {
        return [
          `No issues surfaced in the last ${n("windowWeeks")} weeks — nothing to score yet`,
        ];
      }
      return [
        `${n("issuesSurfaced")} issues across ${n("meetingsReviewed")} meetings in the last ${n("windowWeeks")} weeks`,
        `${n("closureRate")}% of the 4 Ws closed on average`,
        `What: ${n("hasWhat")} · Want: ${n("hasWant")} · Way: ${n("hasWay")} · Who/When: ${n("hasWhoWhen")}`,
      ];
    case "positive_framing": {
      if (n("reviewsWithFraming") === 0) {
        return [
          `No positive-framing scores in the last ${n("windowWeeks")} weeks — the review pipeline needs to re-run against the v2 prompt`,
        ];
      }
      const lines = [
        `Model read ${n("modelScore")}/10 across ${n("reviewsWithFraming")} reviewed meetings`,
        `${n("appreciationCount")} appreciations · ${n("generativeCount")} generative questions · ${n("reframeCount")} reframes`,
      ];
      const totalMoments =
        n("appreciationCount") + n("generativeCount") + n("reframeCount");
      if (totalMoments === 0) {
        lines.push(
          "Score capped at 3 — the model gave a read but flagged no concrete moments"
        );
      } else if (totalMoments < 3) {
        lines.push(
          "Score capped at 6 — limited moments to point to; strengthens as the team names more appreciations, generative questions, and reframes"
        );
      }
      return lines;
    }
    default:
      return [];
  }
}
