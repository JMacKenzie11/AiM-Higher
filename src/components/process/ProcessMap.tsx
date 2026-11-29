import Link from "next/link";
import type { ReactNode } from "react";
import { LOOP, arcPaths, loopLabels } from "./rhythm-loop";
import type { ProcessStatus, StepState } from "@/lib/process/status";
import styles from "./ProcessMap.module.css";

// THE AiMS PROCESS (Jason and Jeff, 2026-11-26 working meeting; prototype
// https://claude.ai/artifact/PMr2JAwanMTF1Hzx7XjuAL). The first card on
// AiMS Implementation: build a team, build planning and execution muscle,
// the strategic plan, then the rhythms (quarterly and annual sessions in
// a loop), with the weekly and monthly work underneath. Each step says
// where the company is, from its own data (lib/process/status.ts).
//
// Drawn in code, not an image: the chevrons are clipped boxes with their
// labels inside, and the loop is an SVG whose geometry is tested
// (rhythm-loop.ts). The map lays itself out from its own width, so on a
// phone the chevrons turn to point down and stack.

const STATE_LABEL: Record<StepState, string> = {
  done: "Done",
  underway: "Underway",
  now: "You are here",
  next: "Next",
};

function Tick() {
  return (
    <svg width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8.5l3 3 7-7" />
    </svg>
  );
}

function Meta({ state, detail, helper, action }: { state: StepState; detail: string; helper: string; action?: ReactNode }) {
  return (
    <div className={styles.meta}>
      <span className={styles.status} data-s={state}>
        {state === "done" ? <Tick /> : null}
        {STATE_LABEL[state]}
      </span>
      <div className={styles.detailBlock}>
        <p className={styles.detail}>{detail}</p>
        {action}
      </div>
      <span className={styles.helper}>
        <i aria-hidden="true">{helper.replace("With ", "").charAt(0)}</i>
        {helper}
      </span>
    </div>
  );
}

function RhythmLoop() {
  return (
    <svg
      className={styles.loop}
      viewBox={`0 0 ${LOOP.width} ${LOOP.height}`}
      role="img"
      aria-label="Rhythms: a quarterly session each quarter and an annual session, in a cycle"
    >
      <defs>
        <marker id="process-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" className={styles.head} />
        </marker>
      </defs>
      {arcPaths().map((d) => (
        <path key={d} d={d} className={styles.arc} markerEnd="url(#process-arrow)" />
      ))}
      {loopLabels().map((l) => (
        <g key={`${l.text}-${l.x}`} className={l.annual ? styles.annual : undefined}>
          <rect x={l.x - l.width / 2} y={l.y - 12} width={l.width} height={24} rx={12} className={styles.pillBg} />
          <text x={l.x} y={l.y + 4} textAnchor="middle" className={styles.pillText}>
            {l.text}
          </text>
        </g>
      ))}
      <rect x={LOOP.cx - 64} y={LOOP.cy - 34} width={128} height={68} rx={12} className={styles.boxBg} />
      <text x={LOOP.cx} y={LOOP.cy - 8} textAnchor="middle" className={styles.boxNum}>
        4
      </text>
      <text x={LOOP.cx} y={LOOP.cy + 16} textAnchor="middle" className={styles.boxText}>
        Rhythms
      </text>
    </svg>
  );
}

export function ProcessMap({
  companyName,
  status,
  planAction,
}: {
  companyName: string;
  status: ProcessStatus;
  // Under step 3: Design the workshop, or Continue your design (SOAR-In,
  // 0332), for the people who can design one.
  planAction?: ReactNode;
}) {
  const { team, muscle, plan, rhythms } = status;
  const chevrons: Array<{ n: number; title: string; tone: string; s: typeof team; helper: string; action?: ReactNode }> = [
    { n: 1, title: "Build a team", tone: "sky", s: team, helper: "With Aimee" },
    { n: 2, title: "Build planning and execution muscle", tone: "cobalt", s: muscle, helper: "With Aimee" },
    { n: 3, title: "Strategic plan", tone: "navy", s: plan, helper: "With SOAR-In", action: planAction },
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
        <ol className={styles.flow}>
          {chevrons.map((c) => (
            <li key={c.n} className={styles.step} data-now={c.s.state === "now" ? "true" : undefined}>
              <div className={styles.chev} data-tone={c.tone}>
                <span className={styles.chevNum}>{c.n}</span>
                <span className={styles.chevTitle}>{c.title}</span>
              </div>
              <Meta state={c.s.state} detail={c.s.detail} helper={c.helper} action={c.action} />
            </li>
          ))}
          <li className={styles.rhythms} data-now={rhythms.state === "now" ? "true" : undefined}>
            <RhythmLoop />
            <Meta state={rhythms.state} detail={rhythms.detail} helper="With SOAR-In and Aimee" />
          </li>
        </ol>
        <div className={styles.cadence}>
          <span className={styles.cadenceLabel}>Every week</span>
          <div className={styles.pills}>
            <Link className={styles.pill} href="/meeting">
              Weekly meeting
            </Link>
            <Link className={styles.pill} href="/measures">
              Reviewing data
            </Link>
            <Link className={styles.pill} href="/issues">
              Solving issues
            </Link>
            <Link className={styles.pill} href="/commitments">
              Making and meeting commitments
            </Link>
          </div>
          <span className={styles.cadenceLabel}>Every month</span>
          <div className={styles.pills}>
            <Link className={styles.pill} href="/ask-aimee">
              One-to-one coaching conversations
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
