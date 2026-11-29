import Link from "next/link";
import { PartGauges } from "@/components/leadership/PartGauges";
import type { LatestMeeting } from "@/lib/leadership/latest-meeting";
import { deltaLine } from "./meetings/[id]/TeamMeetingView";
import { ScoreVideoButton } from "./ScoreVideoButton";
import styles from "./latest-meeting.module.css";

// THE LATEST MEETING, at the top of Meeting Summaries' Team meetings
// (Jason, 2026-11-29: option B, one wide card). The score video, the
// score with its change on the meeting before and the last six, the ten
// parts, a row of counts, and the way into the full summary. A company
// with no summarized meeting yet gets the same card shape, saying what
// will show and how to get the first meeting in.

function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

// "Nov 24", for the card's title.
function titleDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Trend({ points }: { points: LatestMeeting["trend"] }) {
  if (points.length < 2) return null;
  const w = 220;
  const h = 54;
  const values = points.map((p) => p.value);
  const lo = Math.min(...values) - 0.5;
  const hi = Math.max(...values) + 0.5;
  const x = (i: number) => 6 + (i * (w - 40)) / (points.length - 1);
  const y = (v: number) => h - 14 - ((v - lo) / (hi - lo)) * (h - 24);
  const last = points.length - 1;
  return (
    <svg
      className={styles.trend}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`Score over the last ${points.length} meetings: ${values.map((v) => v.toFixed(1)).join(", ")}`}
    >
      <line x1={6} x2={w - 34} y1={h - 14} y2={h - 14} className={styles.trendBase} />
      <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} className={styles.trendLine} />
      {points.map((p, i) => (
        <circle key={p.createdAt} cx={x(i)} cy={y(p.value)} r={i === last ? 4.5 : 2.5} className={i === last ? styles.trendNow : styles.trendDot} />
      ))}
      <text x={x(last) + 8} y={y(points[last].value) + 4} className={styles.trendText}>
        {points[last].value.toFixed(1)}
      </text>
      <text x={6} y={h - 1} className={styles.trendText}>
        {dateLabel(points[0].createdAt)}
      </text>
    </svg>
  );
}

export function LatestMeetingCard({
  latest,
  analyzing,
  uploadHref,
  connectHref,
}: {
  latest: LatestMeeting | null;
  // A meeting is in but none has finished yet.
  analyzing: boolean;
  // Offered only to the people who can upload or connect.
  uploadHref: string | null;
  connectHref: string | null;
}) {
  if (!latest) {
    return (
      <section className={styles.card} aria-labelledby="latest-meeting">
        <header className={styles.band}>
          <h2 id="latest-meeting" className={styles.bandTitle}>
            Overview of your Leadership Meeting
          </h2>
        </header>
        <div className={styles.inner}>
          <div className={styles.videoEmpty}>
            <span className={styles.videoEmptyTitle}>Your meeting video</span>
            <span className={styles.videoEmptyLine}>Your recap will show up after your first meeting transcript is analyzed</span>
          </div>
          <div className={styles.main}>
          <div className={styles.emptyCopy}>
            <h3 className={styles.emptyTitle}>
              {analyzing ? "Your first meeting is being analyzed" : "No meetings summarized yet"}
            </h3>
            <p className={styles.emptyLine}>
              {analyzing
                ? "Its score, how each part of the meeting went and a short video show here when it finishes, with a link to the full summary."
                : "Once a weekly meeting is summarized, its score, how each part of the meeting went and a short video show here, with a link to the full summary."}
            </p>
            {!analyzing && (uploadHref || connectHref) ? (
              <div className={styles.buttons}>
                {uploadHref ? (
                  <a href={uploadHref} className={styles.primary}>
                    Upload a transcript
                  </a>
                ) : null}
                {connectHref ? (
                  <Link href={connectHref} className={styles.soft}>
                    Connect Google Drive or Teams
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
          </div>
        </div>
      </section>
    );
  }

  const { rubric, counts } = latest;
  const delta = rubric && latest.previousValue !== null ? deltaLine(rubric.value, latest.previousValue) : null;
  const chips: Array<[number | null, string]> = [
    [counts.attendees, "people there"],
    [counts.spokeUp, "spoke up"],
    [counts.decisions, counts.decisions === 1 ? "decision made" : "decisions made"],
    [counts.issues, counts.issues === 1 ? "issue worked" : "issues worked"],
    [counts.commitments, counts.commitments === 1 ? "commitment made" : "commitments made"],
  ];
  return (
    <section className={`${styles.card} ${latest.video ? "" : styles.noVideo}`} aria-labelledby="latest-meeting">
      <header className={styles.band}>
        <h2 id="latest-meeting" className={styles.bandTitle}>
          Overview of your {titleDate(latest.createdAt)} Leadership Meeting
        </h2>
      </header>
      <div className={styles.inner}>
      {latest.video ? (
        <ScoreVideoButton embedUrl={latest.video.embedUrl} poster={latest.video.poster} label="the meeting score video" />
      ) : null}
      <div className={styles.main}>
        <div className={rubric ? styles.row : undefined}>
          <div className={styles.scoreCol}>
            <div className={styles.when}>{latest.title}</div>
            {rubric ? (
              <>
                <div className={styles.scoreLine}>
                  <span className={styles.scoreNumber}>{rubric.outOfTen}</span>
                  <span className={styles.scoreDenom}>/ 10</span>
                </div>
                {delta ? (
                  <span className={styles.delta} data-up={delta.up ? "true" : "false"}>
                    {delta.text}
                  </span>
                ) : null}
                <Trend points={latest.trend} />
              </>
            ) : null}
          </div>
          {rubric ? <PartGauges parts={rubric.parts} /> : null}
        </div>
        <div className={styles.foot}>
          <ul className={styles.chips} aria-label="The meeting in numbers">
            {chips
              .filter(([n]) => n !== null)
              .map(([n, label]) => (
                <li key={label} className={styles.chip}>
                  <b>{n}</b> {label}
                </li>
              ))}
          </ul>
          <Link href={`/leadership/meetings/${latest.id}`} className={styles.primary}>
            Open the full summary
          </Link>
        </div>
      </div>
      </div>
    </section>
  );
}
