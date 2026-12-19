import type { PortalBot } from "@/lib/diagnostics/portal";
import s from "./savings.module.css";

// BOT HEALTH (Jason, 2026-12-19: "so they can see their bots and how
// they are running"). Each of the client's bots, the ones needing a look
// first: its name, the status the admin pages show (bots.ts), the tasks
// it does, how often it should run, when it first ran, its last run and
// its runs this week.
// A failed run says only that it didn't finish: why is for system
// admins, and portal_dashboard() never returns it.

const DAY = 86_400_000;

const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function ago(iso: string, now: Date): string {
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return "less than an hour ago";
  if (h < 24) return h === 1 ? "an hour ago" : `${h} hours ago`;
  const d = Math.floor(ms / DAY);
  if (d === 1) return "yesterday";
  return `${d} days ago`;
}

export function BotHealth({ bots, now }: { bots: PortalBot[]; now: Date }) {
  if (bots.length === 0) return null;
  const well = bots.filter((b) => b.status === "running_well").length;
  return (
    <section className={s.card} aria-labelledby="bot-health">
      <div className={s.cardHead}>
        <h2 id="bot-health">Bot health</h2>
        <span>
          {well} of {bots.length} running well
        </span>
      </div>
      <div className={s.cardBody}>
        <ul className={s.botList}>
          {bots.map((b) => (
            <li key={b.id} className={s.bot}>
              <div className={s.botTop}>
                <span className={s.botName}>{b.name}</span>
                <span className={s.health} data-status={b.status}>
                  {b.label}
                </span>
              </div>
              {b.tasks.length ? <p className={s.botTasks}>{b.tasks.join(" · ")}</p> : null}
              <dl className={s.botRuns}>
                <div>
                  <dt>First ran</dt>
                  <dd>{b.firstRanOn ? day(b.firstRanOn) : "Not yet"}</dd>
                </div>
                <div>
                  <dt>Last ran</dt>
                  <dd>
                    {b.lastRunAt ? (
                      <>
                        {day(b.lastRunAt)} <span className={s.botAgo}>({ago(b.lastRunAt, now)}{b.lastFailed ? ", didn't finish" : ""})</span>
                      </>
                    ) : (
                      "None reported yet"
                    )}
                  </dd>
                </div>
              </dl>
              <p className={s.sub}>
                {b.runEvery}
                {" · "}
                {b.runsThisWeek === 1 ? "1 run this week" : `${b.runsThisWeek} runs this week`}
              </p>
              {b.line ? <p className={s.botLine}>{b.line}</p> : null}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
