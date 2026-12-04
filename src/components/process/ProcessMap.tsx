import Link from "next/link";
import type React from "react";
import type { ReactNode } from "react";
import { LOOP, arcPaths, loopLabels } from "./rhythm-loop";
import type { ProcessStatus, StepState, StepStatus } from "@/lib/process/status";
import styles from "./ProcessMap.module.css";

// THE AiMS PROCESS (Jason and Jeff, 2026-11-26 working meeting; prototype
// https://claude.ai/artifact/PMr2JAwanMTF1Hzx7XjuAL, version 3, Jason
// 2026-11-29: "I like that new image - go with that"). The first card on
// AiMS Implementation: build a team, build the team's planning and execution muscle,
// the strategic plan, then the rhythms (quarterly and annual sessions in
// a loop), with the weekly and monthly work underneath. Each step says
// where the company is, from its own data (lib/process/status.ts), and
// who helps with it, as a link that opens them ready for that work.
//
// Drawn in code, not an image: the chevrons are clipped boxes with their
// labels inside, and the loop is an SVG whose geometry is tested
// (rhythm-loop.ts). The four columns share their rows (subgrid), so each
// row lines up across the steps. On a narrow screen the chevrons turn to
// point down and stack. Motion runs once on load (the chevrons rise, the
// arrows draw), never continuously, and not at all under reduced motion.

const STATE_LABEL: Record<StepState, string> = {
  done: "Done",
  underway: "Underway",
  now: "You are here",
  next: "Next",
};

function Tick({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8.5l3 3 7-7" />
    </svg>
  );
}

const ICONS: Record<"team" | "muscle" | "plan", ReactNode> = {
  team: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19c.6-3.2 2.9-5 5.5-5s4.9 1.8 5.5 5" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M15.5 14.2c2.3.1 4.3 1.7 4.9 4.8" />
    </>
  ),
  muscle: (
    <>
      <path d="M4 19h16" />
      <rect x="5.5" y="12" width="3" height="5" rx="1" />
      <rect x="10.5" y="8.5" width="3" height="8.5" rx="1" />
      <rect x="15.5" y="5" width="3" height="12" rx="1" />
    </>
  ),
  plan: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </>
  ),
};

type Helper = { label: string; mark: "A" | "S"; href: string | null; title: string };

function HelperChip({ helper }: { helper: Helper }) {
  const inner = (
    <>
      <i aria-hidden="true" data-mark={helper.mark}>
        {helper.mark}
      </i>
      {helper.label}
    </>
  );
  return helper.href ? (
    <Link href={helper.href} className={styles.helper} title={helper.title}>
      {inner}
      <span className={styles.go} aria-hidden="true">
        →
      </span>
    </Link>
  ) : (
    <span className={styles.helper}>{inner}</span>
  );
}

function Meta({ s, helper, action }: { s: StepStatus; helper?: Helper; action?: ReactNode }) {
  return (
    <div className={styles.meta}>
      <span className={styles.status} data-s={s.state}>
        {s.state === "done" ? <Tick /> : null}
        {STATE_LABEL[s.state]}
      </span>
      <div className={styles.detailBlock}>
        <p className={styles.detail}>{s.detail}</p>
        {action}
      </div>
      {helper ? <HelperChip helper={helper} /> : null}
    </div>
  );
}

// THE OPERATING RHYTHM (Jason, 2026-11-29, option B of
// https://claude.ai/artifact/7usEqp1ucCHBYQFh45VU9f): the weekly and
// monthly work under the four steps, titled, as two coloured bands. The
// weekly habits are stops on one dotted track that repeats.
const svgProps = {
  viewBox: "0 0 24 24",
  width: 20,
  height: 20,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};
function PeopleIcon() {
  return (
    <svg {...svgProps}>
      <circle cx="9" cy="8" r="3" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M3 19c0-3 3-5 6-5s6 2 6 5M15 14c3 0 6 1.5 6 4.5" />
    </svg>
  );
}
function BarsIcon() {
  return (
    <svg {...svgProps}>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </svg>
  );
}
function BulbIcon() {
  return (
    <svg {...svgProps}>
      <path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" />
    </svg>
  );
}
function CheckBoxIcon() {
  return (
    <svg {...svgProps}>
      <rect x="3" y="4" width="18" height="17" rx="3" />
      <path d="M8 12l3 3 5-6" />
    </svg>
  );
}
function ChatIcon() {
  return (
    <svg {...svgProps}>
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
    </svg>
  );
}
function RepeatIcon() {
  return (
    <svg {...svgProps} width={14} height={14}>
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4" />
      <path d="M21 13v2a3 3 0 0 1-3 3H3" />
    </svg>
  );
}

const WEEKLY: Array<{ name: string; where: string; href: string; icon: ReactNode }> = [
  { name: "Weekly meeting", where: "Run the meeting", href: "/meeting", icon: <PeopleIcon /> },
  { name: "Reviewing data", where: "Critical Success Factors", href: "/measures", icon: <BarsIcon /> },
  { name: "Solving issues", where: "Issues", href: "/issues", icon: <BulbIcon /> },
  { name: "Making and meeting commitments", where: "Commitments", href: "/commitments", icon: <CheckBoxIcon /> },
];

function RhythmLoop() {
  return (
    <svg
      className={styles.loop}
      viewBox={`0 0 ${LOOP.width} ${LOOP.height}`}
      role="img"
      aria-label="Implement the rhythms: a quarterly session each quarter and an annual session, in a cycle"
    >
      <defs>
        <linearGradient id="process-arc" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#C7E3F1" />
          <stop offset="1" stopColor="#8CC4DF" />
        </linearGradient>
        <linearGradient id="process-box" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6E8FE6" />
          <stop offset="1" stopColor="#3551A4" />
        </linearGradient>
        <filter id="process-shadow" x="-30%" y="-30%" width="160%" height="170%">
          <feDropShadow dx="0" dy="6" stdDeviation="7" floodColor="#1F3352" floodOpacity="0.28" />
        </filter>
        <marker id="process-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className={styles.head} />
        </marker>
      </defs>
      <ellipse cx={LOOP.cx} cy={LOOP.cy} rx={LOOP.rx} ry={LOOP.ry} className={styles.track} />
      {arcPaths().map((d, k) => (
        <path key={d} d={d} className={styles.arc} markerEnd="url(#process-arrow)" style={{ "--k": k } as React.CSSProperties} />
      ))}
      {loopLabels().map((l) => (
        <g key={`${l.text}-${l.x}`} className={l.annual ? styles.annual : undefined}>
          <rect x={l.x - l.width / 2} y={l.y - 12} width={l.width} height={24} rx={12} className={styles.pillBg} />
          <text x={l.x} y={l.y + 4} textAnchor="middle" className={styles.pillText}>
            {l.text}
          </text>
        </g>
      ))}
      <rect x={LOOP.cx - 66} y={LOOP.cy - 36} width={132} height={72} rx={14} fill="url(#process-box)" filter="url(#process-shadow)" />
      <text x={LOOP.cx} y={LOOP.cy - 14} textAnchor="middle" className={styles.boxNum}>
        STEP 4
      </text>
      {/* Two lines to fit the box (Jeff, 2026-12-04: "implement the
          rhythms, quarterly and annual"). */}
      <text x={LOOP.cx} y={LOOP.cy + 5} textAnchor="middle" className={styles.boxText}>
        Implement
      </text>
      <text x={LOOP.cx} y={LOOP.cy + 23} textAnchor="middle" className={styles.boxText}>
        the rhythms
      </text>
    </svg>
  );
}

export function ProcessMap({
  companyName,
  status,
  planAction,
  soarHref,
  canBuildChart = false,
}: {
  companyName: string;
  status: ProcessStatus;
  // Under step 3: Design the workshop, or Continue your design (SOAR-In,
  // 0332), for the people who can design one.
  planAction?: ReactNode;
  // Where With SOAR-In goes, for the same people; a label for everyone else.
  soarHref?: string | null;
  // The Functional Chart Builder is for the company's admins and coaches;
  // everyone else's step 1 opens plain Aimee.
  canBuildChart?: boolean;
}) {
  const { team, muscle, plan, rhythms } = status;
  const aimee = (href: string, title: string): Helper => ({ label: "With Aimee", mark: "A", href, title });
  const chevrons: Array<{ n: number; key: "team" | "muscle" | "plan"; title: string; tone: string; s: StepStatus; helper: Helper; action?: ReactNode }> = [
    {
      n: 1,
      key: "team",
      title: "Build a team",
      tone: "sky",
      s: team,
      // Aimee with the Functional Chart Builder attached (Jason, 2026-11-29).
      helper: canBuildChart
        ? aimee("/ask-aimee/new?agent=functional-chart-builder", "Opens Aimee with the Functional Chart Builder")
        : aimee("/ask-aimee/new", "Opens a conversation with Aimee"),
    },
    { n: 2, key: "muscle", title: "Build the team's planning and execution muscle", tone: "cobalt", s: muscle, helper: aimee("/ask-aimee/new", "Opens a conversation with Aimee") },
    {
      n: 3,
      key: "plan",
      title: "Co-create a strategic plan",
      tone: "navy",
      s: plan,
      // A label, not a link, when the buttons under the step are there:
      // two ways to the same design read as two different things
      // (Jason, 2026-11-29).
      helper: { label: "With SOAR-In", mark: "S", href: planAction ? null : soarHref ?? null, title: "Opens your workshop design" },
      action: planAction,
    },
  ];
  return (
    <section className={styles.card} aria-labelledby="aims-process">
      <header className={styles.band}>
        <h2 id="aims-process" className={styles.bandTitle}>
          The AiMS Process
        </h2>
        <span className={styles.bandMeta}>
          {companyName} is on step {status.current}
        </span>
      </header>
      <div className={styles.map}>
        {/* ONE NAVY PANEL (Jason, 2026-11-29, option B of
            https://claude.ai/artifact/V8rSn5wM1W88cvTadCZdGS): the steps
            and the operating rhythm on the same blue as the weekly band,
            recoloured to read on it. */}
        <div className={styles.panel}>
        <ol className={styles.flow}>
          {chevrons.map((c) => (
            <li key={c.n} className={styles.step} data-now={c.s.state === "now" ? "true" : undefined}>
              <div className={styles.shape} style={{ "--n": c.n - 1 } as React.CSSProperties}>
                <div className={styles.chev} data-tone={c.tone}>
                  {c.s.state === "done" ? (
                    <span className={styles.doneMark} aria-hidden="true">
                      <Tick />
                    </span>
                  ) : null}
                  <span className={styles.ghost} aria-hidden="true">
                    {c.n}
                  </span>
                  <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {ICONS[c.key]}
                  </svg>
                  <span className={styles.chevNum}>Step {c.n}</span>
                  <span className={styles.chevTitle}>{c.title}</span>
                </div>
              </div>
              <Meta s={c.s} helper={c.helper} action={c.action} />
            </li>
          ))}
          <li className={styles.rhythms} data-now={rhythms.state === "now" ? "true" : undefined}>
            <RhythmLoop />
            {/* No helper on step 4 (Jason, 2026-11-29). The two design
                buttons are placeholders to show what is coming (Jeff,
                2026-12-04: "they won't link to anything yet"), for the
                same people who see step 3's design buttons. */}
            <Meta
              s={rhythms}
              action={
                planAction ? (
                  <div className={styles.actions}>
                    <button type="button" className={styles.actionSecondary} aria-disabled="true" title="Coming soon">
                      Design your annual
                    </button>
                    <button type="button" className={styles.actionSecondary} aria-disabled="true" title="Coming soon">
                      Design a quarterly
                    </button>
                  </div>
                ) : null
              }
            />
          </li>
        </ol>
        <section className={styles.rhythm} aria-labelledby="operating-rhythm">
          <div className={styles.rhythmHead}>
            <h3 id="operating-rhythm" className={styles.rhythmTitle}>
              Your operating rhythm
            </h3>
            <span className={styles.rhythmSub}>
              What happens between quarterly sessions, so you turn your plans into results.
            </span>
          </div>
          <div className={styles.lanes}>
            <div className={`${styles.lane} ${styles.laneWeek}`}>
              <div className={styles.laneLabel}>Every week</div>
              <span className={styles.repeats}>
                <RepeatIcon />
                Repeats
              </span>
              <ul className={styles.track}>
                {WEEKLY.map((w) => (
                  <li key={w.href}>
                    <Link className={styles.stop} href={w.href}>
                      <span className={styles.stopDot}>{w.icon}</span>
                      <span className={styles.stopName}>{w.name}</span>
                      <span className={styles.stopWhere}>{w.where}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            <div className={`${styles.lane} ${styles.laneMonth}`}>
              <div className={styles.laneLabel}>Every month</div>
              <Link className={styles.stop} href="/ask-aimee">
                <span className={styles.stopDot}>
                  <ChatIcon />
                </span>
                <span className={styles.stopName}>One-to-one coaching conversations</span>
                <span className={styles.stopWhere}>Prepare with Aimee</span>
              </Link>
            </div>
          </div>
        </section>
        </div>
      </div>
    </section>
  );
}
