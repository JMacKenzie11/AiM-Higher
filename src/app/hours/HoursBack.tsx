"use client";

import Image from "next/image";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  MAX_HOURS,
  OWN,
  SHARE_OFF,
  canFinish,
  defaultAnswers,
  dollars,
  fixFor,
  oneDecimal,
  roundHalf,
  taskHours,
  totals,
  type Answers,
} from "@/lib/hours-back/scorecard";
import { bookCall, finishScorecard, saveAnswers, startScorecard } from "@/lib/hours-back/actions";
import styles from "./hours.module.css";

// The scorecard, as the approved mockup (Jason, 2026-12-02): the
// landing page's look, three steps, hours a week per task (not how
// often and how long), and nothing promised beyond the landing page.

type Step = 1 | 2 | 3;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export function HoursBack({
  lead,
  kit,
}: {
  lead: { firstName: string; answers: Answers; planSeen: boolean } | null;
  kit: { email: string; firstName: string } | null;
}) {
  const [step, setStep] = useState<Step>(lead ? (lead.planSeen ? 3 : 2) : 1);
  const [started, setStarted] = useState(lead !== null);
  const [answers, setAnswers] = useState<Answers>(lead?.answers ?? defaultAnswers());
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const [newTask, setNewTask] = useState("");
  const [booking, setBooking] = useState(false);
  const top = useRef<HTMLDivElement>(null);

  const t = totals(answers);
  const ready = canFinish(answers);

  // Save as they go, a moment after the last change.
  const firstSave = useRef(true);
  useEffect(() => {
    if (!started) return;
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    const id = setTimeout(() => void saveAnswers(answers), 800);
    return () => clearTimeout(id);
  }, [answers, started]);

  function go(n: Step) {
    if (n > 1 && !started) return;
    if (n === 3 && !ready) return;
    if (n === 3) void finishScorecard(answers);
    setStep(n);
    top.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  function begin(input: { firstName: string; email: string; website?: string; fromKit?: boolean }) {
    setError("");
    start(async () => {
      const r = await startScorecard(input);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      firstSave.current = true;
      setAnswers(r.answers);
      setStarted(true);
      setStep(2);
      top.current?.scrollIntoView();
    });
  }

  function onGate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    begin({
      firstName: String(f.get("firstName") ?? ""),
      email: String(f.get("email") ?? ""),
      website: String(f.get("website") ?? ""),
      fromKit: kit !== null,
    });
  }

  const setTask = (key: string, patch: Partial<{ on: boolean; hours: number }>) =>
    setAnswers((a) => ({ ...a, tasks: a.tasks.map((x) => (x.key === key ? { ...x, ...patch } : x)) }));

  function addTask(e: React.FormEvent) {
    e.preventDefault();
    const name = newTask.trim().slice(0, 120);
    if (!name) return;
    setAnswers((a) => ({ ...a, tasks: [...a.tasks, { key: `custom_${Date.now().toString(36)}`, name, hours: 0, on: true, custom: true }] }));
    setNewTask("");
  }

  async function onBook() {
    setBooking(true);
    const { url } = await bookCall();
    window.location.href = url;
  }

  // The punch-card week: 40 one-hour blocks, filled in order.
  let left = t.hours;
  const blocks = Array.from({ length: 40 }, () => {
    const f = Math.max(0, Math.min(1, left));
    left -= 1;
    return f;
  });

  const welcome = kit && kit.firstName && !started;

  return (
    <div className={styles.page} ref={top}>
      {step === 2 && t.hours > 0 && (
        <div className={styles.mini} aria-hidden="true">
          <span>Lost each week</span>
          <span>
            <b>{oneDecimal(t.hours)}</b> hrs · <b>{dollars(t.yearlyCost)}</b>/yr
          </span>
        </div>
      )}

      <header className={styles.header}>
        <div className={`${styles.wrap} ${styles.headerRow}`}>
          <Image src="/brand/aims-hq-logo-white.png" alt="AiMS HQ" width={148} height={34} className={styles.logo} priority />
          <ol className={styles.steps} aria-label="Steps">
            {(["Start", "Your week", "Your plan"] as const).map((label, i) => {
              const n = (i + 1) as Step;
              return (
                <li key={label}>
                  <button
                    type="button"
                    onClick={() => go(n)}
                    aria-label={`Step ${n}: ${label}`}
                    disabled={(n > 1 && !started) || (n === 3 && !ready && step !== 3)}
                    aria-current={step === n ? "step" : undefined}
                    className={`${styles.stepBtn} ${n < step ? styles.stepDone : ""}`}
                  >
                    <span className={styles.stepN}>{n}</span>
                    <span className={styles.stepLabel}>{label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </header>

      <main>
        {step === 1 && (
          <section className={`${styles.wrap} ${styles.screen}`}>
            <div className={styles.s1}>
              <div>
                <p className={styles.eyebrow}>AiMS Hours Back | Free 10-minute scorecard</p>
                <h1 className={styles.h1}>Where does my week go?</h1>
                <span className={styles.rule} />
                <p className={styles.lede}>
                  Find out how many hours your team loses each week to repetitive work, what it costs you in a year, and where those hours could go
                  instead.
                </p>
                <ul className={styles.gets}>
                  <li>Your lost hours, drawn out on a real working week</li>
                  <li>Your three biggest tasks, ranked by hours</li>
                  <li>A plan ranked by the hours each change could win back</li>
                </ul>
              </div>

              {welcome ? (
                <div className={`${styles.glass} ${styles.gate}`}>
                  <p className={styles.eyebrow}>From your email</p>
                  <h2 className={styles.gateTitle}>Welcome back, {kit.firstName}</h2>
                  <p className={styles.fine}>We know who you are, so there&rsquo;s nothing to fill in. Your answers are saved as you go.</p>
                  <p className={styles.err} role="alert">
                    {error}
                  </p>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.go}`}
                    disabled={pending}
                    onClick={() => begin({ firstName: kit.firstName, email: kit.email, fromKit: true })}
                  >
                    {pending ? "Starting…" : "Start my scorecard"} <span className={styles.arr}>→</span>
                  </button>
                </div>
              ) : (
                <form className={`${styles.glass} ${styles.gate}`} onSubmit={onGate} noValidate>
                  <h2 className={styles.gateTitle}>Start your scorecard</h2>
                  <label className={styles.field} htmlFor="hb-name">
                    First name
                    <input id="hb-name" name="firstName" type="text" autoComplete="given-name" defaultValue={kit?.firstName ?? ""} maxLength={100} />
                  </label>
                  <label className={styles.field} htmlFor="hb-email">
                    Work email
                    <input id="hb-email" name="email" type="email" autoComplete="email" defaultValue={kit?.email ?? ""} maxLength={320} />
                  </label>
                  <label className={styles.trap} aria-hidden="true">
                    Website
                    <input name="website" type="text" tabIndex={-1} autoComplete="off" />
                  </label>
                  <p className={styles.err} role="alert">
                    {error}
                  </p>
                  <button type="submit" className={`${styles.btn} ${styles.go}`} disabled={pending}>
                    {pending ? "Starting…" : "Find my lost hours"} <span className={styles.arr}>→</span>
                  </button>
                  <p className={styles.fine}>We&rsquo;ll email your results so you can come back to them. No spam, unsubscribe any time.</p>
                  <p className={styles.typical}>
                    <span className={styles.pill}>About 10 minutes</span>
                    <span>Your answers are saved as you go.</span>
                  </p>
                </form>
              )}
            </div>
          </section>
        )}

        {step === 2 && (
          <section className={`${styles.wrap} ${styles.screen}`}>
            <div className={styles.s2head}>
              <div>
                <p className={styles.eyebrow}>Step 2 of 3</p>
                <h2 className={styles.h2}>What repetitive work fills your week?</h2>
                <p className={styles.lede}>
                  Count it across your whole team, including you, and tick each one that applies, and set roughly how many hours a week it takes.
                </p>
              </div>
              <div className={styles.goWrap}>
                <button type="button" className={`${styles.btn} ${styles.go} ${styles.notYet}`} onClick={() => go(3)} disabled={!ready}>
                  See my plan <span className={styles.arr}>→</span>
                </button>
                {!ready && <p className={styles.need}>Add hours to at least one task to see your plan.</p>}
              </div>
            </div>
            <div className={styles.s2}>
              <div className={styles.col}>
                <div className={styles.tiles}>
                  {answers.tasks.map((task) => (
                    <div key={task.key} className={`${styles.tile} ${task.on ? styles.tileOn : ""}`}>
                      <button type="button" className={styles.tog} aria-pressed={task.on} onClick={() => setTask(task.key, { on: !task.on })}>
                        <span className={styles.box} />
                        <span>{task.name}</span>
                        <span className={styles.hr}>{oneDecimal(taskHours(task))} h</span>
                      </button>
                      {task.on && (
                        <div className={styles.knob}>
                          Hours a week
                          <div className={styles.stepper}>
                            <button
                              type="button"
                              aria-label={`Fewer hours for ${task.name}`}
                              onClick={() => setTask(task.key, { hours: Math.max(0, roundHalf(task.hours - 0.5)) })}
                            >
                              −
                            </button>
                            <output>{oneDecimal(task.hours)}</output>
                            <button
                              type="button"
                              aria-label={`More hours for ${task.name}`}
                              onClick={() => setTask(task.key, { hours: Math.min(MAX_HOURS, roundHalf(task.hours + 0.5)) })}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <form className={styles.addt} onSubmit={addTask}>
                  <label className={styles.field} htmlFor="hb-new">
                    Something else eating your week?
                  </label>
                  <div className={styles.addRow}>
                    <input id="hb-new" type="text" value={newTask} onChange={(e) => setNewTask(e.target.value)} placeholder="e.g. updating the job board" maxLength={120} />
                    <button type="submit">Add it</button>
                  </div>
                </form>
              </div>

              {t.hours > 0 && (
                <aside className={`${styles.glass} ${styles.result}`} aria-live="polite">
                  <div className={styles.big}>
                    <span>{oneDecimal(t.hours)}</span>
                    <small>
                      hours
                      <br />a week
                    </small>
                  </div>
                  <p className={styles.say}>
                    That&rsquo;s <b>{oneDecimal(t.hours / 8)} working days</b> every week, or <b>{dollars(t.yearlyCost)} a year</b> at{" "}
                    <label className={styles.rateInline} htmlFor="hb-rate">
                      <span aria-hidden="true">$</span>
                      <input
                        id="hb-rate"
                        type="number"
                        min={1}
                        max={1000}
                        step={5}
                        aria-label="An hour of your team's time is worth, in dollars"
                        value={answers.rate}
                        onChange={(e) => setAnswers((a) => ({ ...a, rate: Math.min(1000, Math.max(1, Math.round(Number(e.target.value) || 1))) }))}
                      />
                    </label>{" "}
                    an hour.
                  </p>
                  <p className={styles.rateHint}>Change the hourly value to match your team.</p>
                  <div className={styles.week} aria-hidden="true">
                    {DAYS.map((d, di) => (
                      <div key={d} className={styles.day}>
                        <span>{d}</span>
                        {blocks.slice(di * 8, di * 8 + 8).map((f, k) => (
                          <span key={k} className={styles.blk}>
                            <i style={{ transform: `scaleX(${f})`, transitionDelay: `${(di * 8 + k) * 12}ms` }} />
                          </span>
                        ))}
                      </div>
                    ))}
                  </div>
                  <p className={styles.key}>
                    One block is one hour of a 40-hour week.{" "}
                    {t.hours > 40 && <em>Plus {oneDecimal(t.hours - 40)} more hours than one person&rsquo;s week holds.</em>}
                  </p>
                  <div>
                    <h3 className={styles.topTitle}>Your three biggest tasks</h3>
                    {t.top.length === 0 ? (
                      <p className={styles.fine}>Tick a task to see it here.</p>
                    ) : (
                      t.top.map((x, i) => (
                        <div key={x.key} className={styles.trow}>
                          <span>{x.name}</span>
                          <b>{oneDecimal(taskHours(x))} h</b>
                          <span className={styles.bar}>
                            <i className={i === 0 ? styles.barFirst : undefined} style={{ width: `${Math.round((taskHours(x) / taskHours(t.top[0])) * 100)}%` }} />
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </aside>
              )}
            </div>
          </section>
        )}

        {step === 3 && (
          <section className={`${styles.wrap} ${styles.screen}`}>
            <div className={styles.s3}>
              <div>
                <p className={styles.eyebrow}>Step 3 of 3</p>
                <h2 className={styles.h2}>Your fix plan</h2>
                <span className={styles.rule} />
                <p className={styles.lede}>
                  Your three biggest tasks, ranked by the hours each one could win back. On the discovery call we confirm the hours with you and pick
                  your quickest win.
                </p>
              </div>
              {t.top.length === 0 ? (
                <p className={styles.fine}>Go back and tick at least one task.</p>
              ) : (
                <>
                  <div className={styles.plan}>
                    {t.top.map((x, i) => (
                      <article key={x.key} className={`${styles.glass} ${styles.pc}`}>
                        <div className={styles.pcTop}>
                          <span className={styles.num}>{String(i + 1).padStart(2, "0")}</span>
                          <span className={styles.when}>Time saved</span>
                        </div>
                        <h3>{x.name}</h3>
                        <p>{fixFor(x)}</p>
                        <div className={styles.gain}>
                          <b>{oneDecimal(taskHours(x) * SHARE_OFF)}</b>
                          <span>hours a week, estimated</span>
                        </div>
                      </article>
                    ))}
                  </div>
                  <div className={styles.total}>
                    <b>{oneDecimal(t.hoursBack)} hrs</b>
                    <span>
                      a week, estimated, from these three changes. About {dollars(t.yearlyBack)} a year at the hourly value you set.
                    </span>
                  </div>
                </>
              )}
              <div className={`${styles.glass} ${styles.where}`}>
                <h3>Where would your hours back go?</h3>
                <p className={styles.fine}>This is time gained: the work you should be doing but never get to. Pick anything that isn&rsquo;t getting the time it needs.</p>
                <div className={styles.chips}>
                  {OWN.map((o) => {
                    const on = answers.own.includes(o.key);
                    return (
                      <button
                        key={o.key}
                        type="button"
                        className={styles.chip}
                        aria-pressed={on}
                        onClick={() => setAnswers((a) => ({ ...a, own: on ? a.own.filter((k) => k !== o.key) : [...a.own, o.key] }))}
                      >
                        {o.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className={styles.cta}>
                <div className={styles.stack}>
                  <h2 className={styles.h2}>That&rsquo;s the plan. We&rsquo;ll do the work.</h2>
                  {t.top.length > 0 && (
                    <p>
                      Your three biggest tasks take {oneDecimal(t.topHours)} hours a week, {Math.round((t.topHours / t.hours) * 100)}% of what you found. On
                      the call we check these hours together, and your first automation is running within your first week.
                    </p>
                  )}
                  <p>
                    Our promise: in your first 90 days, you get time saved and time gained that matches your investment, measured on your dashboard at the
                    hourly value we agree on together. If you haven&rsquo;t, we keep working with you until you do.
                  </p>
                  <div>
                    <button type="button" className={`${styles.btn} ${styles.go}`} onClick={onBook} disabled={booking}>
                      Reserve your discovery call <span className={styles.arr}>→</span>
                    </button>
                  </div>
                  <p className={styles.fine}>$500, credited to your engagement. You&rsquo;ll pick your call time right after.</p>
                </div>
                <div className={styles.stack}>
                  <p className={styles.sent}>Your results are on their way to your inbox.</p>
                  <p>
                    <b>On the call</b>
                  </p>
                  <ul className={styles.callList}>
                    <li>We walk through your scorecard and find where the hours go.</li>
                    <li>We agree what an hour of your team&rsquo;s time is worth, so we both measure results the same way.</li>
                    <li>We ask what you and your key people are best at, so every hour we free up has somewhere to go.</li>
                    <li>Then you get a written game plan, ranked by the hours each change will win back.</li>
                  </ul>
                </div>
              </div>
            </div>
          </section>
        )}
      </main>

    </div>
  );
}
