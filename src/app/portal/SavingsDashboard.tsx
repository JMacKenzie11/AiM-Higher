"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { PortalModel } from "@/lib/diagnostics/portal";
import s from "./savings.module.css";

// THE OWNER'S TIME BACK (0334; Jason, 2026-11-30: "a very cool animated
// dashboard where they can easily see their time savings"). Hours saved
// so far, counting up; what that is in work weeks and money; the hours a
// week being saved now, with a pulse while the bots run; the week-by-
// week climb, drawn in; where the time comes from; and what is coming.
// The server renders the final figures, so the page reads complete
// before any script runs; the count-up only plays on top of that, and
// not at all for anyone who prefers reduced motion.

type Props = { model: PortalModel; clientName: string };

const fmt = (n: number, digits = 0) => n.toLocaleString("en-CA", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });

function useCountUp(to: number, ms: number, play: boolean): number {
  const [v, setV] = useState(to);
  useLayoutEffect(() => {
    if (!play || to <= 0) {
      setV(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      setV(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    setV(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, ms, play]);
  return v;
}

function usePlay(): boolean {
  const [play, setPlay] = useState(false);
  useLayoutEffect(() => {
    setPlay(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);
  return play;
}

export function SavingsDashboard({ model, clientName }: Props) {
  const play = usePlay();
  const { savings, live, coming, banner } = model;
  const hours = useCountUp(savings.hours, 2000, play);
  const weeks = useCountUp(savings.hours / 40, 2000, play);
  const money = useCountUp(savings.money, 1800, play);
  const month = useCountUp(savings.hoursThisMonth, 1600, play);
  const perWeek = useCountUp(savings.hoursPerWeekNow, 1200, play);
  const running = live.filter((t) => t.running).length;
  const first = live.map((t) => t.deployedOn).filter((d): d is string => Boolean(d)).sort()[0];

  return (
    <div className={s.wrap}>
      {banner ? (
        <section className={s.banner} data-tone={banner.tone} aria-label="Status">
          <strong>{banner.lead}</strong> {banner.detail}
        </section>
      ) : null}

      <section className={s.dash} aria-labelledby="time-back">
        <p className={s.eyebrow} id="time-back">
          {clientName} · Your time back
        </p>
        <div className={s.top}>
          <div>
            <p className={s.bigLabel}>Hours saved so far</p>
            <p className={s.big}>
              <span data-testid="hours-saved">{fmt(hours)}</span>
              <small>hours</small>
            </p>
            <p className={s.equiv}>
              {savings.hours > 0 ? (
                <>
                  That&rsquo;s <b>{fmt(weeks, 1)}</b> full work weeks back{first ? ` since ${longDate(first)}` : ""}.
                </>
              ) : (
                "Your first automation starts counting the day it goes live."
              )}
            </p>
            {savings.hoursPerWeekNow > 0 ? (
              <p className={s.ticker}>
                <span className={s.pulse} aria-hidden="true" />
                <span>
                  <b>{fmt(perWeek, savings.hoursPerWeekNow % 1 ? 1 : 0)}</b> hours a week saved right now
                </span>
              </p>
            ) : null}
          </div>
          <div className={s.mini}>
            {savings.currency ? (
              <div className={s.ms}>
                <b>
                  ${fmt(money)} <span className={s.cur}>{savings.currency}</span>
                </b>
                <span>What that time is worth</span>
              </div>
            ) : null}
            <div className={s.ms}>
              <b>{fmt(month)}</b>
              <span>Hours saved this month</span>
            </div>
            <div className={s.ms}>
              <b>{running}</b>
              <span>{running === 1 ? "Automation running" : "Automations running"}</span>
            </div>
            <div className={s.ms}>
              <b>{fmt(savings.hoursPerWeekComing, savings.hoursPerWeekComing % 1 ? 1 : 0)}</b>
              <span>More hours a week on the way</span>
            </div>
          </div>
        </div>
        {savings.weeks.length > 1 ? <Climb weeks={savings.weeks} play={play} /> : null}
      </section>

      <div className={s.cards}>
        <section className={s.card} aria-labelledby="time-from">
          <div className={s.cardHead}>
            <h2 id="time-from">Where the time comes from</h2>
            <span>Hours saved so far</span>
          </div>
          <div className={s.cardBody}>
            {live.length === 0 ? (
              <p className={s.muted}>Nothing live yet. As each automation goes live, its hours show here.</p>
            ) : (
              <ul className={s.bars}>
                {live.map((t) => (
                  <Bar key={t.id} name={t.name} hours={t.hours} max={live[0].hours || 1} play={play} running={t.running} sub={`${fmt(t.hoursPerWeek, t.hoursPerWeek % 1 ? 1 : 0)} hours a week${t.deployedOn ? ` since ${longDate(t.deployedOn)}` : ""}`} />
                ))}
              </ul>
            )}
          </div>
        </section>
        <section className={s.card} aria-labelledby="time-next">
          <div className={s.cardHead}>
            <h2 id="time-next">Coming next</h2>
            <span>Hours a week each will save</span>
          </div>
          <div className={s.cardBody}>
            {coming.length === 0 ? (
              <p className={s.muted}>Everything planned is live.</p>
            ) : (
              <ul className={s.pipe}>
                {coming.map((t) => (
                  <li key={t.id}>
                    <span className={s.pipeName}>{t.name}</span>
                    <span className={s.chip} data-status={t.status}>
                      {t.status === "building" ? "Being built" : "Planning"}
                    </span>
                    <span className={s.pipeHours}>+{fmt(t.hoursPerWeek, t.hoursPerWeek % 1 ? 1 : 0)} h</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function Bar({ name, hours, max, play, running, sub }: { name: string; hours: number; max: number; play: boolean; running: boolean; sub: string }) {
  const [grown, setGrown] = useState(true);
  useLayoutEffect(() => {
    if (!play) return;
    setGrown(false);
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => setGrown(true)));
    return () => cancelAnimationFrame(raf);
  }, [play]);
  return (
    <li className={s.bar}>
      <div className={s.barTop}>
        <span>{name}</span>
        <b>{fmt(hours)} h</b>
      </div>
      <div className={s.track}>
        <div className={s.fill} data-running={running || undefined} style={{ transform: `scaleX(${grown ? Math.max(0.02, hours / max) : 0})` }} />
      </div>
      <p className={s.sub}>{running ? sub : `${sub}. Paused: its bot hasn't run lately.`}</p>
    </li>
  );
}

// The cumulative hours, week by week, as an area that draws itself in.
function Climb({ weeks, play }: { weeks: Array<{ start: number; hours: number }>; play: boolean }) {
  const W = 800;
  const H = 220;
  const p = { l: 44, r: 18, t: 14, b: 28 };
  const top = Math.max(1, ...weeks.map((w) => w.hours));
  const step = niceStep(top);
  const max = Math.ceil(top / step) * step;
  const x = (i: number) => p.l + (i * (W - p.l - p.r)) / Math.max(1, weeks.length - 1);
  const y = (v: number) => H - p.b - (v / max) * (H - p.t - p.b);
  const pts = weeks.map((w, i) => `${x(i).toFixed(1)},${y(w.hours).toFixed(1)}`).join(" ");
  const last = weeks.length - 1;
  const every = Math.max(1, Math.ceil(weeks.length / 6));
  const clip = useRef<SVGRectElement>(null);
  useLayoutEffect(() => {
    const r = clip.current;
    if (!r || !play) return;
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 1800);
      r.setAttribute("width", String(W * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    r.setAttribute("width", "0");
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [play]);
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  return (
    <figure className={s.chart}>
      <figcaption>Hours saved, week by week</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Hours saved so far, rising to ${Math.round(weeks[last].hours)}`}>
        <defs>
          <linearGradient id="climb-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--aims-chartreuse)" stopOpacity="0.45" />
            <stop offset="1" stopColor="var(--aims-chartreuse)" stopOpacity="0" />
          </linearGradient>
          <clipPath id="climb-clip">
            <rect ref={clip} x="0" y="0" width={W} height={H} />
          </clipPath>
        </defs>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={p.l} x2={W - p.r} y1={y(v)} y2={y(v)} className={s.grid} />
            <text x={p.l - 8} y={y(v) + 4} textAnchor="end" className={s.axis}>
              {fmt(v)}
            </text>
          </g>
        ))}
        {weeks.map((w, i) =>
          i % every === 0 || i === last ? (
            <text key={w.start} x={x(i)} y={H - 8} textAnchor="middle" className={s.axis}>
              {new Date(w.start).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" })}
            </text>
          ) : null
        )}
        <g clipPath="url(#climb-clip)">
          <polygon fill="url(#climb-fill)" points={`${p.l},${y(0)} ${pts} ${x(last)},${y(0)}`} />
          <polyline fill="none" className={s.line} points={pts} />
        </g>
        <circle cx={x(last)} cy={y(weeks[last].hours)} r="6" className={s.end} />
      </svg>
    </figure>
  );
}

function niceStep(top: number): number {
  const raw = top / 3;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}
