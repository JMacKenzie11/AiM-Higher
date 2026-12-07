import styles from "./plan-tiles.module.css";
import { commitmentsKeptLabel } from "@/lib/facts/plan-progress";
import { keptTooltip } from "./ProgressBar";

// A goal's progress as a ring, sky deepening to navy as on the score
// card gauges (the navy tiles, Jason 2026-12-05). `id` keeps each
// ring's gradient its own: SVG ids are page-wide.

const R = 21;
const C = 2 * Math.PI * R;

export function ProgressRing({ id, percent, label }: { id: string; percent: number | null; label: string }) {
  const p = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const grad = `ring-${id}`;
  return (
    <svg
      className={styles.ring}
      width="52"
      height="52"
      viewBox="0 0 52 52"
      role="img"
      aria-label={percent === null ? label : commitmentsKeptLabel(p)}
    >
      {percent === null ? null : <title>{keptTooltip("goal")}</title>}
      <defs>
        <linearGradient id={grad} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--aims-sky)" />
          <stop offset="1" stopColor="var(--aims-navy)" />
        </linearGradient>
      </defs>
      <circle cx="26" cy="26" r={R} fill="none" className={styles.ringTrack} strokeWidth="6" />
      {p > 0 ? (
        <circle
          cx="26"
          cy="26"
          r={R}
          fill="none"
          stroke={`url(#${grad})`}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${(p / 100) * C} ${C}`}
          transform="rotate(-90 26 26)"
        />
      ) : null}
      <text x="26" y="30" textAnchor="middle" className={styles.ringText}>
        {percent === null ? "—" : `${p}%`}
      </text>
    </svg>
  );
}
